import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by npm run build:widgets (widgets/<name>/ becomes one self-contained HTML file).
import orderFormHtml from "../dist/widgets/order-form/index.html";
import dashboardHtml from "../dist/widgets/dashboard/index.html";
import planHtml from "../dist/widgets/plan/index.html";
import ordersHtml from "../dist/widgets/orders/index.html";
import salesHtml from "../dist/widgets/sales/index.html";
import taskStatusHtml from "../dist/widgets/task-status/index.html";

/**
 * The five widgets (MCP Apps). A widget is an ordinary MCP resource with the
 * ui:// scheme and the MIME type text/html;profile=mcp-app. A tool points at it
 * with _meta.ui.resourceUri; the host then renders it in a sandboxed iframe and
 * sends it the tool's result. The files hold no company data: they are the same
 * for everyone, and the data arrives through tool results.
 */
export const WIDGET_URI = {
  orders: "ui://stockroom/orders.html",
  sales: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  taskStatus: "ui://stockroom/task-status.html",
  dashboard: "ui://stockroom/dashboard.html",
  plan: "ui://stockroom/plan.html",
} as const;

const WIDGETS = [
  { name: "Orders table", uri: WIDGET_URI.orders, html: ordersHtml, description: "A table of orders with a Load more button. Shown by list_orders." },
  { name: "Sales chart", uri: WIDGET_URI.sales, html: salesHtml, description: "A bar chart of revenue by month, product or customer. Shown by get_sales_summary." },
  { name: "New order form", uri: WIDGET_URI.orderForm, html: orderFormHtml, description: "A form to create an order for one of your customers. Shown by open_order_form." },
  { name: "Report task status", uri: WIDGET_URI.taskStatus, html: taskStatusHtml, description: "Progress of a sales report task, then the finished report. Shown by generate_sales_report and get_report_status." },
  { name: "Plan", uri: WIDGET_URI.plan, html: planHtml, description: "Your company's plan and this month's usage. Shown by get_my_plan. It has no payment form." },
  { name: "Dashboard", uri: WIDGET_URI.dashboard, html: dashboardHtml, description: "An intent-driven dashboard made of approved parts (headline numbers, trend, top products, top customers, latest orders, forecast). Shown by show_dashboard." },
] as const;

export function registerWidgets(server: McpServer) {
  for (const w of WIDGETS) {
    registerAppResource(
      server,
      w.name,
      w.uri,
      { description: w.description, mimeType: RESOURCE_MIME_TYPE },
      async (uri) => ({
        // No connections to outside sites are needed, so no CSP exceptions are asked for.
        contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: w.html, _meta: { ui: { prefersBorder: false } } }],
      }),
    );
  }
}
