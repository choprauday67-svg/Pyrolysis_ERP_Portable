/** Response shapes of the FastAPI endpoints this app reads (contract unchanged from Express). */

export interface Commodity {
  name: string;
  currentPrice: string;
  previousPrice: string;
  changePercentage: string;
  trend: "up" | "down" | "stable" | string;
  lastUpdated: string;
}

export interface MarketSummary {
  commodities: Commodity[];
  averageVolatility: number;
}

/** A row of live_rates: the price the Admin set, what buyers are charged. */
export interface Rate {
  product_type: string;
  unit_price: number | string;
  updated_at: string;
}

export interface RateChange {
  id: number;
  product_type: string;
  unit_price: number;
  previous_price: number | null;
  changed_at: string;
  changed_by_name: string | null;
}

export interface DashboardStats {
  summary: {
    currentStock: number;
    tyreDataGap: number;
    currentOilStock: number;
    currentCarbonStock: number;
    currentSteelStock: number;
    currentGasStock: number;
    totalProduction: { oil: number; carbon: number; steel: number; gas: number };
    totalRevenue: number;
    netSales: number;
    gstOutput: number;
    grossBilled: number;
    collected: number;
    receivables: number;
    totalExpenses: number;
    revenueBasis: string;
    netProfit: number;
    avgEfficiency: string;
  };
  strategy: {
    topBuyers: { buyer: string; total_profit: number; total_output: number; avg_price: number }[];
    recommendedAction: string;
  };
  alerts: {
    stockAlert: boolean;
    list: { type: string; message: string }[];
    message: string | null;
    thresholds: { TYRE: number; OIL: number; CARBON: number };
  };
  charts: {
    oilTrends: { date: string; quantity: number }[];
    efficiencyTrends: { date: string; efficiency: number }[];
  };
  marketTrends: MarketSummary | null;
}

export interface Totals {
  oil: number;
  carbon: number;
  steel: number;
  gas: number;
  tyres: number;
  batches: number;
}

export interface PeriodRow {
  period: string;
  oil: number;
  carbon: number;
  steel: number;
  gas: number;
  tyres: number;
  batches: number;
  avg_yield: number | null;
}

export interface ProductionKpis {
  allTime: Totals & { avgYield: number };
  today: Totals;
  thisMonth: Totals;
  monthly: PeriodRow[];
  daily: PeriodRow[];
  stock: { oil: number; carbon: number; steel: number; gas: number; tyres: number; tyreDataGap: number };
  utilization: { total: number; completed: number; inProgress: number; planned: number; percentage: number };
  efficiency: number;
  thresholds: { oil: number; carbon: number; tyres: number };
}

export type OrderStatus =
  | "Pending Payment"
  | "Pending Approval"
  | "Accepted"
  | "Processing"
  | "Shipped"
  | "Completed"
  | "Rejected"
  | "Cancelled";

export interface Booking {
  id: number;
  order_ref?: string | null;
  user_id: number;
  product_type: string;
  quantity: number;
  unit_price?: number | null;
  taxable_amount?: number | null;
  tax_amount?: number | null;
  grand_total?: number | null;
  payment_status?: string | null;
  payment_method?: string | null;
  payment_reference?: string | null;
  payment_amount?: number | null;
  status: OrderStatus | string;
  invoice_number?: string | null;
  generated_invoice_number?: string | null;
  rejection_reason?: string | null;
  delivery_address?: string | null;
  notes?: string | null;
  refund_due?: number | boolean | null;
  created_at: string;
  customer_name?: string | null;
  customer_email?: string | null;
}

export interface ListResponse<T> {
  success: boolean;
  data: T[];
}
