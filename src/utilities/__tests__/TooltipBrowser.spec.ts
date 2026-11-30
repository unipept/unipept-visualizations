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
        // Loaded into the page as a single CommonJS module, which only works as long as Tooltip.ts has no imports.
        const module = ts.transpileModule(readFileSync(resolve(__dirname, "../Tooltip.ts"), "utf8"), {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
        }).outputText;
        source = `(function(exports) { ${module} })(window.TooltipModule = {}); window.Tooltip = TooltipModule.default;`;
        browser = await puppeteer.launch();
    });

    afterAll(async() => {
        await browser.close();
    });

    async function open(body: string, popover: boolean = true, style: string = ""): Promise<Page> {
        const page = await browser.newPage();
        await page.setViewport(viewport);
        await page.setContent(`<!DOCTYPE html>
            <style>body { margin: 0; } .tip { padding: 6px; border: 1px solid black; background: white; } ${style}</style>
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

    describe("with a transition on the tooltip", () => {
        interface Step {
            x: number;
            y: number;
            // Shows this content instead of only moving the tooltip.
            content?: string;
        }

        const steps: Step[] = [
            { x: 20, y: 20, content },
            { x: 380, y: 280 },
            { x: 200, y: 150 },
            { x: 390, y: 20, content: "<div>Bacteria</div><div>Proteobacteria</div><div>Gammaproteobacteria</div>" },
            { x: 30, y: 290 },
            { x: 385, y: 285 }
        ];

        /**
         * Takes the given step and returns the box of the tooltip once every transition on it has finished.
         */
        async function settle(page: Page, step: Step): Promise<Box> {
            return page.evaluate(async(step: Step) => {
                const tooltip = (window as any).Tooltip.create(document.body);
                const event = new MouseEvent("mousemove", { clientX: step.x, clientY: step.y });
                if (step.content) {
                    tooltip.show(event, step.content);
                } else {
                    tooltip.move(event);
                }
                const element = document.querySelector<HTMLElement>(".tip[data-unipept-tooltip]")!;
                await Promise.all(element.getAnimations().map((animation: Animation) => animation.finished));
                const box = element.getBoundingClientRect();
                return {
                    left: box.left, top: box.top, right: box.right, bottom: box.bottom, width: box.width, height: box.height
                };
            }, step);
        }

        async function boxes(page: Page): Promise<Box[]> {
            const result: Box[] = [];
            for (const step of steps) {
                result.push(await settle(page, step));
            }
            return result;
        }

        for (const transition of ["all .2s", "left .2s, top .2s", "all .2s !important"]) {
            it(`should end up where it would without "transition: ${transition}"`, async() => {
                const plain = await open("");
                const expected = await boxes(plain);
                await plain.close();

                const page = await open("", true, `.tip { transition: ${transition}; }`);
                const actual = await boxes(page);

                for (const [index, box] of actual.entries()) {
                    expect(box.left).toBeCloseTo(expected[index].left, 1);
                    expect(box.top).toBeCloseTo(expected[index].top, 1);
                    expect(box.width).toBeCloseTo(expected[index].width, 1);
                    expect(box.height).toBeCloseTo(expected[index].height, 1);
                }

                const inline = await page.evaluate(
                    () => document.querySelector<HTMLElement>(".tip[data-unipept-tooltip]")!.getAttribute("style")
                );
                expect(inline).not.toContain("transition");

                await page.close();
            });

            it(`should still ease the movement with "transition: ${transition}"`, async() => {
                const page = await open("", true, `.tip { transition: ${transition}; }`);
                const start = await settle(page, steps[0]);

                const halfway = await page.evaluate(async() => {
                    (window as any).Tooltip.create(document.body).move(
                        new MouseEvent("mousemove", { clientX: 380, clientY: 280 })
                    );
                    await new Promise((resolve) => setTimeout(resolve, 80));
                    return document.querySelector(".tip[data-unipept-tooltip]")!.getBoundingClientRect().left;
                });
                const end = await settle(page, { x: 380, y: 280 });

                expect(halfway).toBeGreaterThan(start.left + 1);
                expect(halfway).toBeLessThan(end.left - 1);

                await page.close();
            });
        }
    });
});
