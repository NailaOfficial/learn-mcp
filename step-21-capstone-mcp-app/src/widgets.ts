import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by npm run build:widgets (widgets/<name>/ becomes one self-contained HTML file).
import stockHtml from "../dist/widgets/stock/index.html";
import reorderHtml from "../dist/widgets/reorder/index.html";
import poHtml from "../dist/widgets/po/index.html";
import dashboardHtml from "../dist/widgets/dashboard/index.html";

/**
 * The four widgets (MCP Apps). A widget is an ordinary MCP resource with the ui:// scheme and the MIME
 * type text/html;profile=mcp-app. A tool points at it with _meta.ui.resourceUri; the host then renders it
 * in a sandboxed iframe and sends it the tool's result. The files hold no company data: they are the same
 * for everyone, and the data arrives through tool results.
 */
export const WIDGET_URI = {
  stock: "ui://stockroom/stock.v2.html",
  reorder: "ui://stockroom/reorder.v2.html",
  po: "ui://stockroom/purchase-order.v2.html",
  dashboard: "ui://stockroom/inventory-dashboard.v2.html",
} as const;

const WIDGETS = [
  { name: "Stock table", uri: WIDGET_URI.stock, html: stockHtml, description: "A table of products with stock on hand, on order and a low-stock flag, with a Load more button. Shown by list_products." },
  { name: "Reorder suggestions", uri: WIDGET_URI.reorder, html: reorderHtml, description: "Products to reorder, grouped by supplier, with a button that creates a draft purchase order. Shown by suggest_reorder." },
  { name: "Purchase order", uri: WIDGET_URI.po, html: poHtml, description: "One purchase order as a card: supplier, status, lines and total. Shown by get_purchase_order." },
  { name: "Inventory dashboard", uri: WIDGET_URI.dashboard, html: dashboardHtml, description: "An intent-driven dashboard made of approved parts (headline numbers, low stock, top sellers, open orders, weekly sales). Shown by show_inventory_dashboard." },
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
