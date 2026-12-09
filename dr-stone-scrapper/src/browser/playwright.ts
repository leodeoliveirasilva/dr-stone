import type { Browser, BrowserContext, LaunchOptions } from "playwright";

import type { ScrapperSettings } from "../types.js";

const BROWSER_CLOSE_TIMEOUT_MS = 10_000;

export interface BrowserSingleton {
  get(): Promise<Browser>;
  /**
   * Runs `fn` with a launched browser and closes the browser once no other
   * caller is using it, so Chromium does not stay resident between rounds.
   */
  use<T>(fn: (browser: Browser) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface BrowserSingletonHooks {
  onDisconnected?: () => void;
}

export function createBrowserSingleton(
  launch: () => Promise<Browser>,
  hooks: BrowserSingletonHooks = {}
): BrowserSingleton {
  let browser: Browser | null = null;
  let pending: Promise<Browser> | null = null;
  let activeUses = 0;

  const singleton: BrowserSingleton = {
    async get(): Promise<Browser> {
      if (browser && browser.isConnected()) {
        return browser;
      }
      if (!pending) {
        pending = (async () => {
          const launched = await launch();
          launched.once("disconnected", () => {
            if (browser === launched) {
              browser = null;
              hooks.onDisconnected?.();
            }
          });
          browser = launched;
          return launched;
        })().finally(() => {
          pending = null;
        });
      }
      return pending;
    },
    async use<T>(fn: (browser: Browser) => Promise<T>): Promise<T> {
      activeUses += 1;
      try {
        return await fn(await singleton.get());
      } finally {
        activeUses -= 1;
        if (activeUses === 0) {
          await singleton.close();
        }
      }
    },
    async close(): Promise<void> {
      const current = browser;
      browser = null;
      pending = null;
      if (current && current.isConnected()) {
        // A crashed or hung browser must not block the single-job worker:
        // stop waiting after a bound and let the process carry on.
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          current.close().catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, BROWSER_CLOSE_TIMEOUT_MS);
          })
        ]);
        clearTimeout(timer);
      }
    }
  };

  return singleton;
}

const DEFAULT_VIEWPORT = { width: 1366, height: 768 } as const;
const DEFAULT_ACCEPT_LANGUAGE = "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7";
const DEFAULT_BROWSER_ARGS = [
  "--disable-blink-features=AutomationControlled",
  "--disable-dev-shm-usage",
  "--no-sandbox"
] as const;

export interface BrowserLaunchOverrides {
  proxySessionId?: string | null;
}

export function buildBrowserLaunchOptions(
  settings: Pick<ScrapperSettings, "proxyServer" | "proxyUsername" | "proxyPassword">,
  overrides: BrowserLaunchOverrides = {}
): LaunchOptions {
  return {
    headless: true,
    args: [...DEFAULT_BROWSER_ARGS],
    proxy: settings.proxyServer
      ? {
          server: settings.proxyServer,
          username: buildProxyUsername(settings.proxyUsername, overrides.proxySessionId),
          password: settings.proxyPassword ?? undefined
        }
      : undefined
  };
}

type ProxySettingsShape = Pick<
  ScrapperSettings,
  "proxyServer" | "proxyUsername" | "proxyPassword" | "proxyDisabledSources"
>;

export function resolveSourceProxySettings<T extends ProxySettingsShape>(
  sourceName: string,
  settings: T
): T {
  const disabled = settings.proxyDisabledSources.some(
    (entry) => entry.toLowerCase() === sourceName.toLowerCase()
  );
  if (!disabled) {
    return settings;
  }
  return { ...settings, proxyServer: "", proxyUsername: "", proxyPassword: "" };
}

export function buildProxyUsername(
  proxyUsername: string | null | undefined,
  proxySessionId: string | null | undefined
): string | undefined {
  const normalizedUsername = proxyUsername?.trim();
  if (!normalizedUsername) {
    return undefined;
  }

  const normalizedSessionId = proxySessionId?.trim();
  if (!normalizedSessionId) {
    return normalizedUsername;
  }

  return `${normalizedUsername}-session-${normalizedSessionId}`;
}

const HEAVY_RESOURCE_TYPES = new Set(["image", "font", "media"]);

export async function createStealthBrowserContext(
  browser: Browser,
  settings: Pick<ScrapperSettings, "userAgent" | "blockHeavyResources">
): Promise<BrowserContext> {
  const context = await browser.newContext({
    locale: "pt-BR",
    userAgent: settings.userAgent,
    viewport: DEFAULT_VIEWPORT,
    colorScheme: "light",
    deviceScaleFactor: 1,
    extraHTTPHeaders: {
      "accept-language": DEFAULT_ACCEPT_LANGUAGE
    }
  });

  if (settings.blockHeavyResources) {
    await context.route("**/*", (route, request) => {
      if (HEAVY_RESOURCE_TYPES.has(request.resourceType())) {
        return route.abort();
      }
      return route.continue();
    });
  }

  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", {
      get: () => undefined
    });
    Object.defineProperty(navigator, "languages", {
      get: () => ["pt-BR", "pt", "en-US", "en"]
    });
    Object.defineProperty(navigator, "plugins", {
      get: () => [1, 2, 3, 4]
    });
    Object.defineProperty(navigator, "platform", {
      get: () => "Linux x86_64"
    });
    Object.defineProperty(navigator, "vendor", {
      get: () => "Google Inc."
    });

    const browserGlobal = globalThis as typeof globalThis & {
      chrome?: {
        runtime?: Record<string, never>;
      };
    };

    browserGlobal.chrome ??= {
      runtime: {}
    };
  });

  return context;
}
