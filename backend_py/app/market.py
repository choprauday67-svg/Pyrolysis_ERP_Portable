"""Commodity market trends — port of backend/models/commodityTrendModel.js and
backend/services/marketTrendService.js (Phase 5, step 8).

Reads (`commodity_prices`, `commodity_price_history`) serve
/api/market-trends and the dashboard. The simulated price feed updates the
four commodities every 60 seconds, exactly as the Node service did:

  • it runs only in a long-lived server process (uvicorn, Docker), started
    from the FastAPI lifespan — never on Vercel, where Express never started
    it either (app/main.py);
  • one cycle right away, then one every 60 s; a cycle never waits for the
    previous one (setInterval semantics);
  • per commodity: momentum with 2 % shock chance and 0.9 decay, ±1 % base
    volatility, soft bounds to the INR ranges, price rounded to 2 decimals;
    the row is updated and a history row inserted; about 1 cycle in 100
    trims each commodity's history to its newest 1,000 entries.

Each commodity's update (UPDATE + history INSERT) runs in one transaction;
Node ran them as two separate statements.
"""

from __future__ import annotations

import asyncio
import logging
import random
from typing import Any

from sqlalchemy import Connection

from .db import connection, transaction
from .jsonutil import js_number, js_parse_float, js_to_fixed, js_truthy, node_rows
from .sqlcompat import execute

log = logging.getLogger("pyrolysis.market")

COMMODITIES = ["Pyrolysis Oil", "Carbon Black", "Gas", "Steel"]
BASE_VOLATILITY = 0.02
RANGES = {
    "Pyrolysis Oil": (28, 48),
    "Carbon Black": (15, 25),
    "Steel": (30, 45),
    "Gas": (10, 20),
}
INTERVAL_SECONDS = 60


# ── Model reads (commodityTrendModel.js) ───────────────────────────────────────
def all_commodities(conn: Connection) -> list[dict]:
    return node_rows(execute(conn, "SELECT * FROM commodity_prices ORDER BY commodity"))


def commodity_price(conn: Connection, commodity: Any) -> dict | None:
    rows = node_rows(execute(conn, "SELECT * FROM commodity_prices WHERE commodity = ?", [commodity]))
    return rows[0] if rows else None


def price_history(conn: Connection, commodity: Any, limit: Any = 50) -> list[dict]:
    rows = node_rows(execute(conn, "SELECT price, timestamp FROM commodity_price_history WHERE commodity = ? "
                                   "ORDER BY timestamp DESC LIMIT ?", [commodity, limit]))
    rows.reverse()  # chronological order
    return rows


def all_price_histories(conn: Connection, limit: Any = 30) -> dict:
    return {c: price_history(conn, c, limit) for c in COMMODITIES}


def _volatility(commodities: list[dict]) -> float:
    if not commodities:
        return 0
    total = 0.0
    for c in commodities:
        total += abs(js_parse_float(c.get("change_percentage")))
    return js_parse_float(js_to_fixed(total / len(commodities), 2))


def market_trend_summary(conn: Connection) -> dict:
    """getMarketTrendSummary(): used by /api/market-trends/summary and the dashboard."""
    commodities = all_commodities(conn)
    return {
        "commodities": [{
            "name": c.get("commodity"),
            "currentPrice": js_to_fixed(js_parse_float(c.get("current_price")), 2),
            "previousPrice": js_to_fixed(js_parse_float(c.get("previous_price")), 2),
            "changePercentage": js_to_fixed(js_parse_float(c.get("change_percentage")), 2),
            "trend": c.get("trend_direction"),
            "lastUpdated": c.get("last_updated"),
        } for c in commodities],
        "averageVolatility": _volatility(commodities),
    }


def inventory_valuation(conn: Connection, inventory: Any) -> float:
    """calculateInventoryValuation(): production totals × current prices (fallback prices)."""
    total = 0.0
    price_map: dict = {}
    for p in all_commodities(conn):
        price_map[str(p.get("commodity"))] = p.get("current_price")

    def price(name: str, fallback: float) -> float:
        v = price_map.get(name)
        return js_number(v) if js_truthy(v) else fallback

    production = inventory.get("totalProduction") if isinstance(inventory, dict) else None
    if js_truthy(production):
        get = production.get if isinstance(production, dict) else (lambda _k: None)
        oil, carbon, steel = get("oil"), get("carbon"), get("steel")
        if js_truthy(oil):
            total += js_number(oil) * price("Pyrolysis Oil", 38)
        if js_truthy(carbon):
            total += js_number(carbon) * price("Carbon Black", 20)
        if js_truthy(steel):
            total += js_number(steel) * price("Steel", 38)
    return js_parse_float(js_to_fixed(total, 2))


# ── Writes (updateCommodityPrice, cleanupOldHistory) ───────────────────────────
def update_commodity_price(commodity: str, new_price: float) -> dict:
    with transaction() as conn:
        existing = commodity_price(conn, commodity)
        previous = js_number(existing["current_price"]) if existing else new_price
        change = ((new_price - previous) / previous) * 100 if previous != 0 else 0
        trend = "up" if change > 0.1 else ("down" if change < -0.1 else "stable")
        execute(conn, "UPDATE commodity_prices SET current_price = ?, previous_price = ?, trend_direction = ?, "
                      "change_percentage = ?, last_updated = CURRENT_TIMESTAMP WHERE commodity = ?",
                [new_price, previous, trend, js_to_fixed(float(change), 2), commodity])
        execute(conn, "INSERT INTO commodity_price_history (commodity, price) VALUES (?, ?)", [commodity, new_price])
    return {"commodity": commodity, "newPrice": new_price, "previousPrice": previous,
            "changePercentage": change, "trendDirection": trend}


def cleanup_old_history() -> None:
    try:
        for commodity in COMMODITIES:
            with transaction() as conn:
                keep = execute(conn, "SELECT id FROM commodity_price_history WHERE commodity = ? "
                                     "ORDER BY timestamp DESC LIMIT 1000", [commodity])
                if keep:
                    execute(conn, "DELETE FROM commodity_price_history WHERE commodity = ? AND id < ?",
                            [commodity, keep[-1]["id"]])
        log.info("Cleaned up old price history")
    except Exception:  # noqa: BLE001 — as in Node: logged, never fatal
        log.exception("Error cleaning up price history")


# ── Simulated feed (marketTrendService.js) ─────────────────────────────────────
class MarketTrendService:
    def __init__(self, rng: random.Random | None = None):
        self.rng = rng or random.Random()
        self.trends: dict[str, dict] = {}
        self._task: asyncio.Task | None = None

    def initialize_trends(self) -> None:
        self.trends = {c: {"momentum": 0.0, "momentumChange": 0.0, "direction": 0} for c in COMMODITIES}

    def calculate_new_price(self, commodity: str, current_price: float) -> float:
        trend = self.trends[commodity]
        lo, hi = RANGES.get(commodity, (10, 100))
        if current_price > hi * 2 or current_price < lo * 0.5:  # legacy USD value: reset
            current_price = (lo + hi) / 2
        if self.rng.random() < 0.02:  # market shock
            trend["direction"] = -1 if self.rng.random() < 0.5 else 1
            trend["momentumChange"] = (self.rng.random() - 0.5) * 0.2
        else:
            trend["momentumChange"] *= 0.90
            trend["momentum"] += trend["momentumChange"]
        trend["momentum"] = max(-0.05, min(0.05, trend["momentum"]))
        base_change = (self.rng.random() - 0.5) * BASE_VOLATILITY
        total_change = base_change + trend["momentum"] * 0.5
        new_price = current_price * (1 + total_change)
        if new_price > hi:
            new_price -= (new_price - hi) * 0.2
        if new_price < lo:
            new_price += (lo - new_price) * 0.2
        return js_parse_float(js_to_fixed(new_price, 2))

    def simulate_market_movement(self) -> None:
        try:
            for commodity in COMMODITIES:
                with connection() as conn:
                    price = commodity_price(conn, commodity)
                if price:
                    new_price = self.calculate_new_price(commodity, js_number(price["current_price"]))
                    update_commodity_price(commodity, new_price)
            if self.rng.random() < 0.01:
                cleanup_old_history()
        except Exception:  # noqa: BLE001 — logged; the next cycle runs anyway
            log.exception("Error in market simulation")

    async def _run(self, interval: float) -> None:
        while True:
            # setInterval semantics: start the cycle, do not wait for it.
            asyncio.get_running_loop().run_in_executor(None, self.simulate_market_movement)
            await asyncio.sleep(interval)

    def start(self, interval: float = INTERVAL_SECONDS) -> None:
        if self._task is not None:
            log.warning("Market Trend Service is already running")
            return
        self.initialize_trends()
        self._task = asyncio.get_running_loop().create_task(self._run(interval))
        log.info("Market Trend Service started (update interval: %sms)", int(interval * 1000))

    def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            self._task = None
            log.info("Market Trend Service stopped")


service = MarketTrendService()
