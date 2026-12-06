import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by npm run build:widgets (widgets/<name>/ becomes one self-contained HTML file).
import orderFormHtml from "../dist/widgets/order-form/index.html";
import ordersHtml from "../dist/widgets/orders/index.html";
import salesHtml from "../dist/widgets/sales/index.html";

/**
 * The three widgets (MCP Apps). A widget is an ordinary MCP resource with the
 * ui:// scheme and the MIME type text/html;profile=mcp-app. A tool points at it
 * with _meta.ui.resourceUri; the host then renders it in a sandboxed iframe and
 * sends it the tool's result. The files hold no company data: they are the same
 * for everyone, and the data arrives through tool results.
 */
export const WIDGET_URI = {
  orders: "ui://stockroom/orders.html",
  sales: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
} as const;

const WIDGETS = [
  { name: "Orders table", uri: WIDGET_URI.orders, html: ordersHtml, description: "A table of orders with a Load more button. Shown by list_orders." },
  { name: "Sales chart", uri: WIDGET_URI.sales, html: salesHtml, description: "A bar chart of revenue by month, product or customer. Shown by get_sales_summary." },
  { name: "New order form", uri: WIDGET_URI.orderForm, html: orderFormHtml, description: "A form to create an order for one of your customers. Shown by open_order_form." },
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
