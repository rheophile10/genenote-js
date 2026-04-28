import { test, expect, type Page } from "@playwright/test";

async function injectFsStubs(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const wipe = async (handle: FileSystemDirectoryHandle): Promise<void> => {
      const names: string[] = [];
      // @ts-expect-error - entries() exists at runtime
      for await (const [name] of handle.entries()) names.push(name);
      for (const name of names) {
        try {
          await handle.removeEntry(name, { recursive: true });
        } catch {
          // ignore
        }
      }
    };
    // @ts-expect-error - replace the picker
    window.showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      await wipe(root);
      Object.defineProperty(root, "name", { value: "test-project", configurable: true });
      return root;
    };
    indexedDB.deleteDatabase("genenote");
  });
}

async function openTestProject(page: Page): Promise<void> {
  await page.goto("/");
  await page.locator("#landing-open").click();
  await expect(page.locator("#main")).toBeVisible();
  await expect(page.locator("#canvas")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await injectFsStubs(page);
});

test("by default reserved segments are hidden; only example segments show", async ({ page }) => {
  await openTestProject(page);
  await expect(page.locator("#play-button")).toBeVisible();
  for (const segment of ["weather", "clothing"]) {
    await expect(page.locator(`#canvas g[data-node-id="${segment}"]`)).toHaveCount(1);
  }
  for (const segment of ["config", "indexes", "state", "input"]) {
    await expect(page.locator(`#canvas g[data-node-id="${segment}"]`)).toHaveCount(0);
  }
  await expect(page.locator("#filter-toggle")).toHaveText("Show hidden");
});

test("Show hidden reveals the reserved segments at reduced opacity", async ({ page }) => {
  await openTestProject(page);
  await page.locator("#filter-toggle").click();
  await expect(page.locator("#filter-toggle")).toHaveText("Hide hidden");
  for (const segment of ["config", "indexes", "state", "input"]) {
    const node = page.locator(`#canvas g[data-node-id="${segment}"]`);
    await expect(node).toHaveCount(1);
    await expect(node).toHaveAttribute("opacity", "0.4");
  }
  await page.locator("#filter-toggle").click();
  await expect(page.locator(`#canvas g[data-node-id="config"]`)).toHaveCount(0);
});

test("the per-segment hide checkbox filters that segment out and persists", async ({ page }) => {
  await openTestProject(page);
  // weather is visible by default. Hide it via the checkbox.
  await page.locator(`#canvas g[data-node-id="weather"] circle`).first().click();
  await expect(page.locator("#hide-segment-checkbox")).toBeVisible();
  await page.locator("#hide-segment-checkbox").check();
  await expect(page.locator(`#canvas g[data-node-id="weather"]`)).toHaveCount(0);

  // Toggle Show hidden and confirm weather reappears at 0.4 opacity.
  await page.locator("#filter-toggle").click();
  const weather = page.locator(`#canvas g[data-node-id="weather"]`);
  await expect(weather).toHaveCount(1);
  await expect(weather).toHaveAttribute("opacity", "0.4");

  // Verify it persisted to disk.
  const json = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const genenote = await root.getDirectoryHandle(".genenote");
    const nodes = await genenote.getDirectoryHandle("nodes");
    const weather = await nodes.getDirectoryHandle("weather");
    const fileHandle = await weather.getFileHandle("node.json");
    return JSON.parse(await (await fileHandle.getFile()).text());
  });
  expect(json.hidden).toBe(true);
});

test("clicking play with no edits runs a no-op recalc and reports it", async ({ page }) => {
  await openTestProject(page);
  await page.locator("#play-button").click();
  await expect(page.locator("#status")).toContainText(/Recalculated/);
  await expect(page.locator("#status")).toContainText(/no pending edits/);
});

test("selecting a segment shows its cels in the editor", async ({ page }) => {
  await openTestProject(page);
  await page.locator(`#canvas g[data-node-id="weather"] circle`).first().click();
  await expect(page.locator("#cels-editor")).toBeVisible();
  await expect(page.locator("#cels-editor .cel-row")).toHaveCount(2);
  await expect(page.locator("#cels-editor .cel-row").first()).toHaveAttribute(
    "data-cel-key",
    "weather_condition",
  );
});

test("editing an editable cel marks the play button dirty", async ({ page }) => {
  await openTestProject(page);
  await page.locator(`#canvas g[data-node-id="weather"] circle`).first().click();
  await expect(page.locator("#cels-editor")).toBeVisible();

  const editable = page.locator(
    `#cels-editor .cel-row[data-cel-key="weather_temperature"] .cel-value`,
  );
  await editable.fill("42");

  await expect(page.locator("#play-button")).toHaveClass(/dirty/);
  await expect(editable).toHaveClass(/dirty/);
});

test("example segments load with a derived edge from weather to clothing", async ({ page }) => {
  await openTestProject(page);
  await expect(page.locator(`#canvas g[data-node-id="weather"]`)).toHaveCount(1);
  await expect(page.locator(`#canvas g[data-node-id="clothing"]`)).toHaveCount(1);
  // links.json should contain a weather -> clothing edge after boot.
  const edges = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const genenote = await root.getDirectoryHandle(".genenote");
    const fileHandle = await genenote.getFileHandle("links.json");
    const file = await fileHandle.getFile();
    return JSON.parse(await file.text());
  });
  expect(edges.edges).toContainEqual({ from: "weather", to: "clothing" });
});

test("changing weather_temperature recomputes clothing_suggestion", async ({ page }) => {
  await openTestProject(page);
  // Select weather, edit temperature.
  await page.locator(`#canvas g[data-node-id="weather"] circle`).first().click();
  await expect(page.locator("#cels-editor")).toBeVisible();
  const tempRow = page.locator(`#cels-editor .cel-row[data-cel-key="weather_temperature"] .cel-value`);
  await tempRow.fill("-5");
  await page.locator("#play-button").click();
  await expect(page.locator("#status")).toContainText(/Recalculated/);

  // Now select clothing and check the suggestion reflects cold weather.
  await page.locator(`#canvas g[data-node-id="clothing"] circle`).first().click();
  await expect(page.locator("#cels-editor")).toBeVisible();
  const suggestionRow = page.locator(
    `#cels-editor .cel-row[data-cel-key="clothing_suggestion"] .cel-value`,
  );
  await expect(suggestionRow).toHaveValue(/Heavy coat/);
});

test("editing then playing applies the write and clears dirty state", async ({ page }) => {
  await openTestProject(page);
  await page.locator(`#canvas g[data-node-id="weather"] circle`).first().click();
  await expect(page.locator("#cels-editor")).toBeVisible();

  const editable = page.locator(
    `#cels-editor .cel-row[data-cel-key="weather_condition"] .cel-value`,
  );
  await editable.fill("rainy");

  await page.locator("#play-button").click();
  await expect(page.locator("#status")).toContainText(/Recalculated/);
  await expect(page.locator("#play-button")).not.toHaveClass(/dirty/);
});
