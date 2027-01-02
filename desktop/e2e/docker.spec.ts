// Needs Docker with the Docker version of IntuitRead in it, running or stopped, and these papers:
// INTUITREAD_DOCKER_PAPER is the title of one. .github/workflows/desktop.yml sets it up.
import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";

import { Desk } from "./app";

const title = process.env.INTUITREAD_DOCKER_PAPER ?? "";
test.skip(!title, "INTUITREAD_DOCKER_PAPER is not set");

const containers = () => execFileSync("docker", ["ps", "-a", "--format", "{{.Names}} {{.State}}"], { encoding: "utf8" }).trim().split("\n").sort();

test("a new app offers to bring over the library of the Docker version", async () => {
  test.setTimeout(180_000);
  const before = containers();
  const desk = new Desk({ docker: true });
  try {
    await desk.open();
    const said = await desk.answer("Bring Over");
    await expect.poll(async () => (await said()).join("\n"), { timeout: 120_000 }).toContain("brought over");
    expect((await said())[0]).toContain("from the Docker version?");
    await desk.page.getByRole("button", { name: "Skip" }).click();
    await desk.page.getByText(title).first().click();
    await expect(desk.page.locator("canvas").first()).toBeVisible();
    expect(containers()).toEqual(before);
    await desk.quit();
  } finally {
    await desk.app?.close().catch(() => {});
  }
});
