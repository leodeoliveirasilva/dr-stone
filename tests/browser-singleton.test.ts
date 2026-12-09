import { EventEmitter } from "node:events";

import type { Browser } from "playwright";
import { describe, expect, test } from "vitest";

import { createBrowserSingleton } from "../dr-stone-scrapper/src/browser/playwright.js";

function createFakeBrowser(): Browser & { closeCalls: number } {
  const emitter = new EventEmitter();
  let connected = true;
  const fake = Object.assign(emitter, {
    closeCalls: 0,
    isConnected: () => connected,
    close: async () => {
      fake.closeCalls += 1;
      connected = false;
      emitter.emit("disconnected");
    }
  });
  return fake as unknown as Browser & { closeCalls: number };
}

describe("browser singleton", () => {
  test("closes the browser after use so it does not stay resident", async () => {
    const launched: Array<Browser & { closeCalls: number }> = [];
    const singleton = createBrowserSingleton(async () => {
      const browser = createFakeBrowser();
      launched.push(browser);
      return browser;
    });

    await singleton.use(async () => "first");
    await singleton.use(async () => "second");

    expect(launched).toHaveLength(2);
    expect(launched.map((browser) => browser.closeCalls)).toEqual([1, 1]);
  });

  test("keeps the browser open while another caller still uses it", async () => {
    const launched: Array<Browser & { closeCalls: number }> = [];
    const singleton = createBrowserSingleton(async () => {
      const browser = createFakeBrowser();
      launched.push(browser);
      return browser;
    });

    let releaseFirst: () => void = () => undefined;
    const first = singleton.use(
      () => new Promise<void>((resolve) => {
        releaseFirst = resolve;
      })
    );
    await singleton.use(async () => undefined);

    expect(launched).toHaveLength(1);
    expect(launched[0].closeCalls).toBe(0);

    releaseFirst();
    await first;
    expect(launched[0].closeCalls).toBe(1);
  });

  test("closes the browser even when the search throws", async () => {
    const launched: Array<Browser & { closeCalls: number }> = [];
    const singleton = createBrowserSingleton(async () => {
      const browser = createFakeBrowser();
      launched.push(browser);
      return browser;
    });

    await expect(
      singleton.use(async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    expect(launched[0].closeCalls).toBe(1);
  });
});
