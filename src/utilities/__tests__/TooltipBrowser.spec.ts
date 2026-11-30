import { readFileSync } from "fs";
import { resolve } from "path";
import ts from "typescript";
import puppeteer, { Browser, Page } from "puppeteer";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

/**
 * The placement of the tooltip in a browser that does layout, which JSDOM does not.
 */
describe("Tooltip in a browser", () => {
    const viewport = { width: 400, height: 300 };
    const content = "<div>Gammaproteobacteria</div><div>Count: 1234</div>";

    let browser: Browser;
    let source: string;

    beforeAll(async() => {
        source = ts.transpileModule(readFileSync(resolve(__dirname, "../Tooltip.ts"), "utf8"), {
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
        }).outputText.replace("export default class Tooltip", "window.Tooltip = class Tooltip");
        browser = await puppeteer.launch();
    });

    afterAll(async() => {
        await browser.close();
    });

    async function open(body: string, popover: boolean = true): Promise<Page> {
        const page = await browser.newPage();
        await page.setViewport(viewport);
        await page.setContent(`<!DOCTYPE html>
            <style>body { margin: 0; } .tip { padding: 6px; border: 1px solid black; background: white; }</style>
            ${body}`);
        if (!popover) {
            await page.evaluate(() => delete (HTMLElement.prototype as Partial<HTMLElement>).popover);
        }
        await page.addScriptTag({ content: source });
        return page;
    }

    async function showAt(page: Page, x: number, y: number, container: string | null = null): Promise<Box> {
        return page.evaluate((x: number, y: number, content: string, container: string | null) => {
            const tooltip = (window as any).Tooltip.create(document.body, container);
            tooltip.show(new MouseEvent("mousemove", { clientX: x, clientY: y }), content);
            const box = document.querySelector(".tip[data-unipept-tooltip]")!.getBoundingClientRect();
            return {
                left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height
            };
        }, x, y, content, container);
    }

    function expectInside(box: Box): void {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.top).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(viewport.width);
        expect(box.bottom).toBeLessThanOrEqual(viewport.height);
    }

    it("should keep the tooltip whole and inside the viewport near the right and bottom edges", async() => {
        const page = await open("");

        const free = await showAt(page, 20, 20);
        expect(free.left).toEqual(30);
        expect(free.top).toEqual(30);

        for (const [x, y] of [[viewport.width - 5, 20], [20, viewport.height - 5], [viewport.width - 5, viewport.height - 5]]) {
            const box = await showAt(page, x, y);
            expectInside(box);
            expect(box.width).toEqual(free.width);
            expect(box.height).toEqual(free.height);
        }

        await page.close();
    });

    it("should place the tooltip in client coordinates in a transformed container without popover support", async() => {
        const page = await open(
            "<div id=\"container\" style=\"transform: translate(40px, 30px) scale(0.5);\"></div>",
            false
        );

        const free = await showAt(page, 20, 20, "#container");
        expect(free.left).toBeCloseTo(30);
        expect(free.top).toBeCloseTo(30);

        const corner = await showAt(page, viewport.width - 50, viewport.height - 10, "#container");
        expectInside(corner);
        expect(corner.right).toBeCloseTo(viewport.width - 60);
        expect(corner.bottom).toBeCloseTo(viewport.height - 20);

        await page.close();
    });
});
