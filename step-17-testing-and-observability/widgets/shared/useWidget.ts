import { useHostStyleVariables, useApp, type App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";

/**
 * What every widget needs from the host, in one hook:
 *   - connects to the host (the standard MCP Apps handshake over postMessage);
 *   - hands back the tool's structuredContent (the same data the model got) when the tool result arrives;
 *   - remembers the arguments the tool was called with (ontoolinput);
 *   - applies the host's theme and CSS variables (useHostStyleVariables also sets data-theme), so the widget matches Claude or ChatGPT, light or dark.
 * Only standard MCP Apps APIs are used (no ChatGPT-only window.openai calls), so it works in both.
 */
export function useWidget<Data>(name: string) {
  const [data, setData] = useState<Data | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [input, setInput] = useState<Record<string, unknown>>({});

  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created: App) => {
      created.ontoolinput = (params) => setInput((params.arguments ?? {}) as Record<string, unknown>);
      created.ontoolresult = (result) => {
        if (result.isError) {
          const first = result.content?.find((c) => c.type === "text");
          setToolError(first && "text" in first ? first.text : "The tool returned an error.");
          return;
        }
        setToolError(null);
        setData((result.structuredContent ?? null) as Data | null);
      };
    },
  });

  useHostStyleVariables(app, app?.getHostContext());
  return { app, isConnected, connectError: error, data, setData, toolError, input };
}
