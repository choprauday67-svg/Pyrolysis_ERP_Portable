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

/* ── Management screens (classic tools rebuilt) ────────────────────────────── */

export type InvoiceStatus = "Draft" | "Pending" | "Paid" | "Overdue" | "Cancelled";

export interface Invoice {
  id: number;
  invoice_number: string;
  invoice_date: string;
  customer_id?: number | null;
  customer_name: string;
  gst_number: string;
  address: string;
  phone?: string | null;
  taxable_amount: number | string;
  cgst: number | string;
  sgst: number | string;
  igst: number | string;
  total_amount: number | string;
  payment_status: InvoiceStatus | string;
  /** Zoho Invoice link (Phase 6); absent when Zoho isn't connected. */
  zoho_invoice_id?: string | null;
  zoho_status?: "sent" | "paid" | "void" | "payment_pending" | "void_pending" | string | null;
  place_of_supply?: string | null;
  cancel_reason?: string | null;
  booking_id?: number | null;
  created_at?: string;
}

export interface InvoiceItem {
  id: number;
  invoice_id: number;
  product_description: string;
  quantity: number | string;
  rate: number | string;
  tax_percent: number | string;
  taxable_amount: number | string;
  cgst: number | string;
  sgst: number | string;
  igst: number | string;
  total_amount: number | string;
}

export interface Customer {
  id: number;
  name: string;
  gst_number: string;
  phone?: string | null;
  address: string;
  created_at?: string;
}

export interface UserRow {
  id: number;
  name: string;
  email: string;
  role: string;
  is_active: number | boolean;
  created_at?: string;
}

export interface Batch {
  id: number;
  batch_number: string;
  date: string;
  input_tyres: number | string;
  oil_output: number | string | null;
  carbon_output: number | string | null;
  steel_output: number | string | null;
  gas_output: number | string | null;
  status: "Planned" | "In-Progress" | "Completed" | string;
}

export interface MonthlyProfit {
  success: boolean;
  month: string;
  revenue: number;
  gst_output: number;
  gross_billed: number;
  collected: number;
  receivables: number;
  expense: number;
  estimated_cost: number;
  profit: number;
  profit_percentage: number | string;
  revenue_basis: string;
}

export interface GstRow {
  invoice_number: string;
  invoice_date: string;
  customer_name: string;
  gst_number: string;
  taxable_amount: number | string;
  cgst: number | string;
  sgst: number | string;
  igst: number | string;
  total_amount: number | string;
  payment_status: string;
}

export interface ProductProfit {
  product: string;
  quantity: number;
  revenue: number;
  estimated_cost: number;
  profit: number;
  profit_percentage: number | string;
}

export interface ProfitAnalytics {
  success: boolean;
  metrics: {
    total_revenue: number;
    total_expenses: number;
    total_profit: number;
    total_margin: number | string;
    gst_output: number;
    gross_billed: number;
    collected: number;
    receivables: number;
    revenue_basis: string;
    sales_dispatch_revenue: number | string;
    sales_dispatch_cost: number | string;
    sales_dispatch_profit: number | string;
    sales_dispatch_margin: number | string;
    products_count: number;
  };
  products: ProductProfit[];
  highestProfitProduct: ProductProfit | null;
  lowestProfitProduct: ProductProfit | null;
  revenueContribution: { product: string; revenue: number; contribution: number | string }[];
  reconciliation?: {
    dispatchRevenue: number;
    uninvoicedDispatch: number;
    invoiceTaxable: number;
    gstCollected: number;
    invoiceTotal: number;
    variance: number;
  };
}
