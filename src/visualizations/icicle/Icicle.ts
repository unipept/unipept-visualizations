import * as d3 from "d3";

import IcicleSettings, { IcicleCellInfo } from "./IcicleSettings";
import IciclePreprocessor from "./IciclePreprocessor";
import IcicleLayout, { IcicleCell, IcicleView } from "./IcicleLayout";
import DataNode, { DataNodeLike } from "./../../DataNode";
import Tooltip from "./../../utilities/Tooltip";
import StyleUtilities from "./../../utilities/StyleUtilities";
import HostUtilities from "./../../utilities/HostUtilities";
import ColorUtils from "./../../color/ColorUtils";
import { Transition } from "./../../transition";

type Rect = { x: number, y: number, width: number, height: number };

/**
 * Maps a rectangle of one view onto the place it has in another view, one axis at a time.
 */
type ViewMapping = { sx: number, tx: number, sy: number, ty: number };

type MeasureContext = { font: string, measureText(text: string): { width: number } };

/**
 * What the icicle knows about a node of the data.
 */
type NodeRecord = { parent: DataNode | null, level: number | null, depth: number, branch: number };

const ROOT_COLOR = "#d9d9de";
const OTHER_COLOR = "#ececf0";
const ZIGZAG = "M0,0 l2.5,-3 l3,6 l3,-6 l3,6 l2.5,-3";
const CHEVRON = "M-2,-4 L2,0 L-2,4";

/**
 * Draws a hierarchy as levels of cells. The children of a cell divide it in proportion to their counts; a count that is
 * in no child takes no room, so a cell shows its share among its siblings rather than its count against the whole
 * chart, and the tooltip gives the count that is in no child.
 */
export default class Icicle {
    private readonly settings: IcicleSettings;
    private readonly root: DataNode;
    private readonly records: Map<DataNode, NodeRecord> = new Map();
    private readonly layout: IcicleLayout;

    private currentRoot: DataNode;
    private view: IcicleView | null = null;
    private rects: Map<string, Rect> = new Map();
    private cellElements: Map<string, SVGGElement> = new Map();
    private hoverPath: SVGGElement[] = [];

    private tooltip!: Tooltip;

    private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
    private headerGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
    private cellGroup: d3.Selection<SVGGElement, unknown, null, undefined>;
    private clipRect: d3.Selection<SVGRectElement, unknown, null, undefined>;

    private resizeObserver: ResizeObserver | null = null;
    private readonly teardown = () => this.stopFollowing();
    private pendingSize: { width: number, height: number } | null = null;
    private frameRequest: number | null = null;

    private measureContext: MeasureContext | null = null;
    private readonly textWidths: Map<string, number> = new Map();

    constructor(
        // Public so that an embedding application can reach the rendered output, for example to export the SVG
        // that was drawn into it.
        public readonly element: HTMLElement,
        data: DataNodeLike,
        options: IcicleSettings = new IcicleSettings()
    ) {
        this.settings = this.fillOptions(options);

        if (this.settings.enableTooltips) {
            this.tooltip = Tooltip.create(this.element, this.settings.tooltipContainer);
        }

        this.initCss();
        this.initMeasureContext();

        this.root = new IciclePreprocessor().preprocessData(data);
        this.indexHierarchy();

        this.layout = new IcicleLayout({
            levelOf: (node: DataNode) => this.records.get(node)?.level ?? null,
            compare: this.settings.sortNodes,
            enableGrouping: this.settings.enableGrouping,
            groupMinShare: this.settings.groupMinShare,
            groupMaxChildren: this.settings.groupMaxChildren,
            otherLabel: this.settings.otherLabel,
            maxLevels: this.settings.levels,
            hideEmptyLevels: this.settings.hideEmptyLevels
        });

        this.currentRoot = this.root;

        HostUtilities.clear(this.element, this.settings.tooltipContainer);

        this.svg = d3.select(this.element)
            .append("svg")
            .attr("version", "1.1")
            .attr("xmlns", "http://www.w3.org/2000/svg")
            .style("font-family", this.settings.font)
            // A drawing that follows its element must not keep that element (a flex or grid item, for example) from
            // getting narrower than the drawing.
            .style("max-width", this.settings.autoResize === "off" ? "none" : "100%");
        this.setSvgSize();

        // Cells that move out of view during a zoom are cut off at the border of the room for the cells, so that they
        // do not cover the headers.
        const clipId = `icicle-clip-${Math.floor(Math.random() * 2 ** 32)}`;
        this.clipRect = this.svg.append("defs").append("clipPath").attr("id", clipId).append("rect");

        this.headerGroup = this.svg.append("g").attr("class", "headers");
        this.cellGroup = this.svg.append("g").attr("class", "cells").attr("clip-path", `url(#${clipId})`);

        this.adoptHostSize();
        this.render(this.root, true, false);
        this.followHost();
    }

    /**
     * Stops following the size of the element and, while the icicle still owns the element, removes what it drew and
     * its class, and hides its tooltip. Calling it again does nothing.
     */
    public destroy() {
        this.stopFollowing();
        HostUtilities.offClear(this.element, this.teardown);
        // An element that another visualization took over is left alone.
        if (this.ownsElement()) {
            Tooltip.hideFor(this.element, this.settings.tooltipContainer);
            this.svg.remove();
            this.element.classList.remove(this.settings.className);
        }
    }

    /**
     * Reset the current view of the visualization. The root of the data becomes the root of the visualization again.
     */
    public reset() {
        this.render(this.root, false);
    }

    /**
     * Change the root of the visualization to the node with a given ID. If no node was found, nothing happens. A group
     * of merged children has no ID of its own and cannot be the target. A node without a level has no cell: the view
     * then shows its visible descendants, and zooming out goes to the nearest ancestor with a cell. When ids repeat,
     * the first node with the id in tree order (depth first) is taken.
     *
     * @param nodeId ID of the node that should now become the new root of the tree.
     * @param triggerCallback Should the `rerootCallback` be triggered for this node?
     */
    public reroot(nodeId: number, triggerCallback: boolean = true) {
        const find = (n: DataNode): DataNode | undefined => n.id === nodeId
            ? n
            : n.children.reduce<DataNode | undefined>((found, c) => found ?? find(c), undefined);
        const node = find(this.root);
        if (node) {
            this.render(node, triggerCallback);
        }
    }

    /**
     * Change the size of the visualization. The current root is kept.
     *
     * @param newWidth The new width (in pixels).
     * @param newHeight The new height (in pixels).
     */
    public resize(newWidth: number, newHeight: number) {
        this.settings.width = newWidth;
        this.settings.height = newHeight;
        this.setSvgSize();
        this.render(this.currentRoot, false, false);
    }

    private fillOptions(options: any = undefined): IcicleSettings {
        const output = Object.assign(new IcicleSettings(), options);
        // Object.assign is shallow: padding that names only some sides keeps the default for the others.
        output.padding = Object.assign(new IcicleSettings().padding, options?.padding);
        return output;
    }

    private initCss() {
        const elementClass = this.settings.className;

        StyleUtilities.applyStyle(this.element, elementClass, `
            .${elementClass} svg {
                display: block;
            }
            .${elementClass} .cell {
                cursor: pointer;
            }
            .${elementClass} .cell text, .${elementClass} .cell path {
                pointer-events: none;
            }
            .${elementClass} .cell > .shape {
                transition: opacity .15s;
            }
            .${elementClass} svg.hovering .cell:not(.on-path) > .shape {
                opacity: .45;
            }
            .${elementClass} .cell:focus {
                outline: none;
            }
            .${elementClass} .cell:focus-visible > .shape > rect.main {
                stroke: #1a73e8;
                stroke-width: 2px;
            }
            .${elementClass} .header rect {
                fill: #e9e9ef;
            }
            .${elementClass} .header text {
                fill: #2f2f3a;
                font-weight: 600;
            }
        `);
    }

    private setSvgSize() {
        this.svg
            .attr("viewBox", `0 0 ${this.settings.width} ${this.settings.height}`)
            .attr("width", this.settings.width)
            .attr("height", this.settings.height);
    }

    /**
     * Records the parent, level, depth and branch of every node of the data.
     */
    private indexHierarchy() {
        const branchOrder = this.root.children.slice().sort(this.settings.sortNodes);

        // `descendants` lists every parent before its children, which the clamping of levels relies on.
        for (const node of d3.hierarchy<DataNode>(this.root).descendants()) {
            const parent = node.parent ? this.records.get(node.parent.data)! : null;

            let ancestorLevel: number | null = null;
            for (let a = node.parent; a && ancestorLevel === null; a = a.parent) {
                ancestorLevel = this.records.get(a.data)!.level;
            }
            const requested = Math.round(this.settings.getLevel(node));
            const level = !Number.isFinite(requested) || requested < 0
                ? null
                : ancestorLevel === null ? requested : Math.max(requested, ancestorLevel + 1);

            this.records.set(node.data, {
                parent: node.parent?.data ?? null,
                level,
                depth: node.depth,
                branch: node.depth === 0 ? -1 : node.depth === 1 ? branchOrder.indexOf(node.data) : parent!.branch
            });
        }
    }

    // Following the size of the element.

    /**
     * The content box of the element, or null when it has no size (when it is hidden or not in a document).
     */
    private hostSize(): { width: number, height: number } | null {
        const view = this.element.ownerDocument.defaultView;
        if (!view || !this.element.isConnected) {
            return null;
        }
        const style = view.getComputedStyle(this.element);
        const px = (value: string) => Number.parseFloat(value) || 0;
        const width = this.element.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
        const height = this.element.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
        return width > 0 ? { width, height } : null;
    }

    private adoptHostSize() {
        const size = this.settings.autoResize === "off" ? null : this.hostSize();
        if (size) {
            this.applySize(size.width, size.height, false);
        }
    }

    /**
     * Is the drawing of this icicle still in the element? It is not after the element was cleared or taken over.
     */
    private ownsElement(): boolean {
        return this.svg.node()?.parentNode === this.element;
    }

    private followHost() {
        if (this.settings.autoResize === "off" || typeof ResizeObserver === "undefined") {
            return;
        }

        this.resizeObserver = new ResizeObserver((entries: ResizeObserverEntry[]) => {
            if (!this.ownsElement()) {
                this.stopFollowing();
                return;
            }
            // A detached or hidden element reports no size; it is laid out again once it has one.
            const box = entries[entries.length - 1].contentRect;
            if (box.width > 0) {
                this.pendingSize = { width: box.width, height: box.height };
                this.scheduleResize();
            }
        });
        this.resizeObserver.observe(this.element);
        HostUtilities.onClear(this.element, this.teardown);
    }

    /**
     * Lays out the latest size of the element once, at the next animation frame.
     */
    private scheduleResize() {
        if (this.frameRequest !== null) {
            return;
        }
        const view = this.element.ownerDocument.defaultView;
        const run = () => {
            this.frameRequest = null;
            const size = this.pendingSize;
            this.pendingSize = null;
            if (!this.ownsElement()) {
                this.stopFollowing();
            } else if (size) {
                this.applySize(size.width, size.height, true);
            }
        };
        this.frameRequest = view?.requestAnimationFrame ? view.requestAnimationFrame(run) : window.setTimeout(run, 0);
    }

    private stopFollowing() {
        this.resizeObserver?.disconnect();
        this.resizeObserver = null;
        this.pendingSize = null;
        if (this.frameRequest !== null) {
            const view = this.element.ownerDocument.defaultView;
            if (view?.cancelAnimationFrame) {
                view.cancelAnimationFrame(this.frameRequest);
            } else {
                window.clearTimeout(this.frameRequest);
            }
            this.frameRequest = null;
        }
    }

    private applySize(width: number, height: number, render: boolean) {
        const newWidth = Math.floor(width);
        const newHeight = this.settings.autoResize === "size" && height > 0 ? Math.floor(height) : this.settings.height;

        if (newWidth === this.settings.width && newHeight === this.settings.height) {
            return;
        }
        if (render) {
            this.resize(newWidth, newHeight);
        } else {
            this.settings.width = newWidth;
            this.settings.height = newHeight;
            this.setSvgSize();
        }
    }

    // Text.

    private initMeasureContext() {
        try {
            this.measureContext = typeof OffscreenCanvas !== "undefined"
                ? new OffscreenCanvas(1, 1).getContext("2d")
                : this.element.ownerDocument.createElement("canvas").getContext("2d");
        } catch (_e) {
            this.measureContext = null;
        }
    }

    private get headerFontSize(): number {
        return this.settings.fontSize - 1;
    }

    private get secondaryFontSize(): number {
        return Math.max(8, this.settings.fontSize - 2);
    }

    private textWidth(text: string, fontSize: number, weight: number = 400): number {
        const font = `${weight} ${fontSize}px ${this.settings.font}`;
        const key = `${font}\n${text}`;

        let width = this.textWidths.get(key);
        if (width === undefined) {
            if (this.measureContext) {
                this.measureContext.font = font;
                width = this.measureContext.measureText(text).width;
            } else {
                width = text.length * fontSize * 0.6;
            }
            // Labels change with every view, so the cache only keeps the recent ones.
            if (this.textWidths.size > 5000) {
                this.textWidths.clear();
            }
            this.textWidths.set(key, width);
        }
        return width;
    }

    /**
     * Shortens a text with an ellipsis until it fits in the given width. Returns an empty string when fewer than
     * three characters of a shortened text would fit.
     */
    private fitText(text: string, maxWidth: number, fontSize: number, weight: number = 400): string {
        if (maxWidth <= 0) {
            return "";
        }
        if (this.textWidth(text, fontSize, weight) <= maxWidth) {
            return text;
        }

        let low = 0;
        let high = text.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (this.textWidth(text.slice(0, middle).trimEnd() + "…", fontSize, weight) <= maxWidth) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        return low < 3 ? "" : text.slice(0, low).trimEnd() + "…";
    }

    // Geometry.

    private horizontal(): boolean {
        return this.settings.orientation !== "vertical";
    }

    private get headerSize(): number {
        return this.settings.levelNames.length > 0 ? Math.round(this.headerFontSize * 2.2) : 0;
    }

    /**
     * The room the cells are drawn in, split into the level axis and the count axis.
     */
    private frame() {
        const p = this.settings.padding;
        const { width, height } = this.settings;
        return this.horizontal()
            ? {
                levelStart: p.left, levelEnd: width - p.right,
                countStart: p.top + this.headerSize, countEnd: height - p.bottom, headerStart: p.top
            }
            : {
                levelStart: p.top, levelEnd: height - p.bottom,
                countStart: p.left + this.headerSize, countEnd: width - p.right, headerStart: p.left
            };
    }

    /**
     * The relative size of each level: equal, or after the longest label in the column (see `enableLabelWidths`).
     */
    private levelWeights(view: IcicleView, countLength: number): number[] {
        const s = this.settings;
        if (!s.enableLabelWidths || !this.horizontal()) {
            return view.levels.map(() => 1);
        }

        // Only labels that are drawn count, each as wide as it is drawn. A cell that covers more than one shown level
        // has the room of all of them for its label, so it does not size any single column.
        const widest: Map<number, number> = new Map(view.levels.map(level => [level, 4 * s.fontSize]));
        for (const cell of view.cells) {
            const height = this.insetLength((cell.to - cell.from) * countLength);
            const spans = view.levels.filter(l => l >= cell.startLevel && l <= cell.endLevel).length;
            if (cell.kind === "bridge" || spans > 1 || !this.showsLabel(height)) {
                continue;
            }
            const info = this.infoFor(cell.node, cell);
            let width = this.textWidth(s.getLabel(cell.node, info), s.fontSize);
            if (this.showsSecondaryLabel(height)) {
                width = Math.max(width, this.textWidth(s.getSecondaryLabel(cell.node, info), this.secondaryFontSize));
            }
            width += 2 * s.labelPadding + this.markRoom(cell, height) + s.cellGap;
            widest.set(cell.startLevel, Math.min(20 * s.fontSize, Math.max(widest.get(cell.startLevel)!, width)));
        }
        return view.levels.map(level => widest.get(level)!);
    }

    /**
     * The least room each level needs: `minLevelSize`, and in the horizontal orientation the width of its header.
     */
    private columnMinimums(levels: number[]): number[] {
        const s = this.settings;
        return levels.map(level => {
            const name = this.horizontal() ? s.levelNames[level] || "" : "";
            const header = name
                ? this.textWidth(name, this.headerFontSize, 600) + 2 * s.labelPadding + s.cellGap + 1
                : 0;
            return Math.max(header, s.minLevelSize);
        });
    }

    /**
     * Divides the level axis by the weights, giving every column at least its minimum while the minimums fit.
     */
    private columnSizes(levels: number[], weights: number[], length: number): number[] {
        const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
        const minimums = this.columnMinimums(levels);
        if (minimums.reduce((a, b) => a + b, 0) > length + 1e-9) {
            return weights.map(w => length * w / totalWeight);
        }

        // Columns below their minimum are set to it, and the others share the rest, until none is below.
        const fixed = new Set<number>();
        for (;;) {
            const fixedLength = Array.from(fixed).reduce((total, i) => total + minimums[i], 0);
            const freeWeight = weights.reduce((total, w, i) => fixed.has(i) ? total : total + w, 0) || 1;
            const sizes = weights.map((w, i) => fixed.has(i) ? minimums[i] : (length - fixedLength) * w / freeWeight);
            const below = sizes.map((size, i) => !fixed.has(i) && size < minimums[i] - 1e-9 ? i : -1)
                .filter(i => i >= 0);
            if (below.length === 0) {
                return sizes;
            }
            below.forEach(i => fixed.add(i));
        }
    }

    /**
     * The number of first levels whose minimums fit, at least two (see `minLevelSize`).
     */
    private fittingLevels(levels: number[], levelLength: number): number {
        if (this.settings.minLevelSize <= 0 || levels.length <= 2) {
            return levels.length;
        }
        for (let shown = levels.length; shown > 2; shown--) {
            if (this.columnMinimums(levels.slice(0, shown)).reduce((a, b) => a + b, 0) <= levelLength + 1e-9) {
                return shown;
            }
        }
        return 2;
    }

    /**
     * Lays out the view of a root: one placement, limited to the levels that fit.
     */
    private computeView(root: DataNode): { view: IcicleView, all: number[] } {
        const s = this.settings;
        const frame = this.frame();
        const countLength = Math.max(1, frame.countEnd - frame.countStart);

        const placement = this.layout.place(root, s.minCellSize / countLength, s.minNodeSize / countLength);
        const full = this.layout.view(placement);
        const fitting = this.fittingLevels(full.levels, Math.max(0, frame.levelEnd - frame.levelStart));
        const view = fitting < full.levels.length ? this.layout.view(placement, full.levels[fitting - 1]) : full;

        return { view, all: full.levels };
    }

    /**
     * Computes the rectangle of every cell of a view (without the gap between cells), and the place of each level.
     */
    private computeRects(view: IcicleView): { rects: Map<string, Rect>, columns: Map<number, [number, number]> } {
        const frame = this.frame();
        const countLength = Math.max(0, frame.countEnd - frame.countStart);
        const levelLength = Math.max(0, frame.levelEnd - frame.levelStart);
        const sizes = this.columnSizes(view.levels, this.levelWeights(view, countLength), levelLength);

        const columns: Map<number, [number, number]> = new Map();
        let position = frame.levelStart;
        view.levels.forEach((level, i) => {
            columns.set(level, [position, position + sizes[i]]);
            position += sizes[i];
        });

        const rects: Map<string, Rect> = new Map();
        for (const cell of view.cells) {
            let levelFrom = Infinity;
            let levelTo = -Infinity;
            for (const [level, [start, end]] of columns) {
                if (level >= cell.startLevel && level <= cell.endLevel) {
                    levelFrom = Math.min(levelFrom, start);
                    levelTo = Math.max(levelTo, end);
                }
            }
            const countFrom = frame.countStart + cell.from * countLength;
            const countTo = frame.countStart + cell.to * countLength;
            rects.set(cell.key, this.horizontal()
                ? { x: levelFrom, y: countFrom, width: levelTo - levelFrom, height: countTo - countFrom }
                : { x: countFrom, y: levelFrom, width: countTo - countFrom, height: levelTo - levelFrom });
        }
        return { rects, columns };
    }

    /**
     * The mapping from the rectangles of the new view onto the old view, based on a cell both views draw: the new
     * root when zooming in, the old root when zooming out. Null when the views share no such cell.
     */
    private viewMapping(newView: IcicleView, newRects: Map<string, Rect>): ViewMapping | null {
        if (!this.view) {
            return null;
        }
        // Into or out of an expanded group: along the count axis, the cell of the group maps onto the root cell that
        // stands for its parent, so that the members grow out of the group or shrink into it. Along the level axis,
        // the part from the start of the parent to the column of the members maps onto itself.
        const expansion = this.expansion(newView);
        if (expansion) {
            const [expanded, expandedRects, collapsedRects] = expansion.into
                ? [newView, newRects, this.rects]
                : [this.view, this.rects, newRects];
            const member = expanded.cells.find(c => c.startLevel === expansion.level && c.key !== expanded.rootKey);
            const inExpanded = this.levelSpan(expandedRects.get(expanded.rootKey),
                member && expandedRects.get(member.key), expandedRects.get(expanded.rootKey));
            const inCollapsed = this.levelSpan(collapsedRects.get(expanded.rootKey),
                collapsedRects.get(expansion.key), collapsedRects.get(expansion.key));
            const mapping = expansion.into
                ? this.mappingBetween(inCollapsed, inExpanded, inCollapsed, inExpanded)
                : this.mappingBetween(inExpanded, inCollapsed, inExpanded, inCollapsed);
            if (mapping) {
                return mapping;
            }
        }
        for (const key of [newView.rootKey, this.view.rootKey]) {
            const mapping = this.mappingBetween(this.rects.get(key), newRects.get(key), this.rects.get(key),
                newRects.get(key));
            if (mapping) {
                return mapping;
            }
        }
        return null;
    }

    /**
     * When a new view expands a group of the current view, or the current view is an expanded group of the new view:
     * the key of the cell of that group and the direction. Null otherwise, and for a group that is its own root cell.
     */
    private expansion(newView: IcicleView): { key: string, level: number, into: boolean } | null {
        if (!this.view) {
            return null;
        }
        const into = this.layout.groupOf(newView.root);
        if (into && newView.rootKey !== into.key && this.rects.has(into.key)) {
            return { key: into.key, level: into.level, into: true };
        }
        const out = this.layout.groupOf(this.view.root);
        if (out && this.view.rootKey !== out.key && newView.cells.some(c => c.key === out.key)) {
            return { key: out.key, level: out.level, into: false };
        }
        return null;
    }

    /**
     * The rectangle that runs along the level axis from the start of one rectangle to the start of another, and along
     * the count axis as a third. Undefined when one is missing.
     */
    private levelSpan(from: Rect | undefined, to: Rect | undefined, count: Rect | undefined): Rect | undefined {
        if (!from || !to || !count) {
            return undefined;
        }
        return this.horizontal()
            ? { x: from.x, width: to.x - from.x, y: count.y, height: count.height }
            : { x: count.x, width: count.width, y: from.y, height: to.y - from.y };
    }

    /**
     * The mapping that takes two rectangles of the new view onto two of the old view: one along the level axis and one
     * along the count axis. Null when one is missing or empty.
     */
    private mappingBetween(
        levelBefore: Rect | undefined,
        levelAfter: Rect | undefined,
        countBefore: Rect | undefined,
        countAfter: Rect | undefined
    ): ViewMapping | null {
        if (!levelBefore || !levelAfter || !countBefore || !countAfter) {
            return null;
        }
        const [xBefore, xAfter, yBefore, yAfter] = this.horizontal()
            ? [levelBefore, levelAfter, countBefore, countAfter]
            : [countBefore, countAfter, levelBefore, levelAfter];
        if ([xBefore.width, xAfter.width, yBefore.height, yAfter.height].some(size => size <= 0)) {
            return null;
        }
        const sx = xBefore.width / xAfter.width;
        const sy = yBefore.height / yAfter.height;
        return { sx, tx: xBefore.x - sx * xAfter.x, sy, ty: yBefore.y - sy * yAfter.y };
    }

    private static mapRect(rect: Rect, m: ViewMapping): Rect {
        return {
            x: m.sx * rect.x + m.tx,
            y: m.sy * rect.y + m.ty,
            width: m.sx * rect.width,
            height: m.sy * rect.height
        };
    }

    private static invertRect(rect: Rect, m: ViewMapping): Rect {
        return {
            x: (rect.x - m.tx) / m.sx,
            y: (rect.y - m.ty) / m.sy,
            width: rect.width / m.sx,
            height: rect.height / m.sy
        };
    }

    /**
     * The drawn rectangle of a cell: half the gap taken off each side, but at most a quarter of its size, so that a gap
     * never hides a thin cell.
     */
    private inset(rect: Rect): Rect {
        const halfX = Math.min(this.settings.cellGap / 2, Math.max(0, rect.width) / 4);
        const halfY = Math.min(this.settings.cellGap / 2, Math.max(0, rect.height) / 4);
        return {
            x: rect.x + halfX,
            y: rect.y + halfY,
            width: Math.max(0, rect.width - 2 * halfX),
            height: Math.max(0, rect.height - 2 * halfY)
        };
    }

    /**
     * The drawn rectangle of a cell, from the rectangles a function gives for the cells of the view. A bridge starts
     * inside the cell it joins, by the corner radius of that cell plus the largest corner radius the bridge can get
     * plus one pixel (but never more than the size of that cell): enough to cover both rounded corners at the junction,
     * so that the two read as one shape without a seam.
     */
    private shapeRect(cell: IcicleCell, raw: (c: IcicleCell) => Rect): Rect {
        const inner = this.inset(raw(cell));
        if (cell.kind !== "bridge" || !cell.parent) {
            return inner;
        }
        const parent = this.shapeRect(cell.parent, raw);
        const radius = Math.min(this.settings.cornerRadius, (this.horizontal() ? inner.height : inner.width) / 4);
        if (this.horizontal()) {
            const overlap = Math.min(this.radiusOf(parent) + radius + 1, parent.width);
            const x = parent.x + parent.width - overlap;
            return { ...inner, x, width: inner.x + inner.width - x };
        }
        const overlap = Math.min(this.radiusOf(parent) + radius + 1, parent.height);
        const y = parent.y + parent.height - overlap;
        return { ...inner, y, height: inner.y + inner.height - y };
    }

    private radiusOf(rect: Rect): number {
        const side = Math.min(rect.width, rect.height);
        return side < 4 ? 0 : Math.min(this.settings.cornerRadius, side / 4);
    }

    // What the functions in the settings get.

    /**
     * The info about a node (and its cell, when it has one) that the function settings get.
     */
    private infoFor(node: DataNode, cell?: IcicleCell): IcicleCellInfo {
        const group = this.layout.groupOf(node);
        const record = this.records.get(group ? group.members[0] : node);
        return {
            kind: group ? "other" : "node",
            grouped: group ? group.members : [],
            parent: group ? this.layout.dataParentOf(node) ?? null : record?.parent ?? null,
            branch: record?.branch ?? -1,
            depth: record?.depth ?? 0,
            hiddenLevels: cell?.hiddenLevels ?? false,
            notToScale: !!group && !!cell && cell.scale < 1 - 1e-9,
            expandedGroup: cell?.part ?? null
        };
    }

    /**
     * The cell whose node, color and group stand for a cell: a bridge stands for the cell it belongs to (for a unit
     * inside a unit, the cell of the outer unit). Null for a bridge below a root without a cell.
     */
    private owner(cell: IcicleCell): IcicleCell | null {
        let current: IcicleCell | null = cell;
        while (current && current.kind === "bridge") {
            current = current.parent;
        }
        return current;
    }

    private colorOf(cell: IcicleCell): string {
        const target = this.owner(cell)!;
        const info = this.infoFor(target.node, target);
        const palette = this.settings.colorPalette;

        let color: string;
        if (info.kind === "other") {
            color = OTHER_COLOR;
        } else if (info.branch < 0 || palette.length === 0) {
            color = ROOT_COLOR;
        } else {
            const lighten = Math.min(0.35 + 0.1 * (info.depth - 1), 0.85);
            color = d3.rgb(d3.interpolateLab(palette[info.branch % palette.length], "#fff")(lighten)).formatHex();
        }
        return this.settings.getColor(target.node, color, info);
    }

    // Rendering.

    private render(root: DataNode, triggerCallback: boolean = true, animate: boolean = true) {
        const s = this.settings;
        this.currentRoot = root;
        this.clearHoverPath();

        const { view, all } = this.computeView(root);
        const { rects, columns } = this.computeRects(view);
        const mapping = animate ? this.viewMapping(view, rects) : null;
        const fading = mapping ? this.expansion(view)?.key ?? null : null;
        const oldRects = this.rects;
        this.view = view;
        this.rects = rects;

        const duration = animate ? s.animationDuration : 0;
        this.renderHeaders(view, columns, duration);
        this.setClip();
        const cells = this.renderCells(view, rects, oldRects, mapping, duration, fading);
        this.renderLabels(cells, rects, duration);

        if (triggerCallback) {
            s.rerootCallback(root, this.infoFor(root, view.cells.find(c => c.node === root)));
        }
        s.visibleLevelsCallback(view.levels.slice(), all.slice());
    }

    /**
     * Sets the position, size and corners of the rectangles of a selection or transition of cells.
     */
    private setRects(target: any, rectOf: (d: IcicleCell) => Rect) {
        const cache: Map<IcicleCell, Rect> = new Map();
        const get = (d: IcicleCell) => cache.get(d) ?? cache.set(d, rectOf(d)).get(d)!;
        target.attr("x", (d: IcicleCell) => get(d).x)
            .attr("y", (d: IcicleCell) => get(d).y)
            .attr("width", (d: IcicleCell) => get(d).width)
            .attr("height", (d: IcicleCell) => get(d).height)
            .attr("rx", (d: IcicleCell) => this.radiusOf(get(d)))
            .attr("ry", (d: IcicleCell) => this.radiusOf(get(d)));
    }

    /**
     * Fades a selection in once the cells have reached their new place.
     */
    private fadeIn(target: d3.Selection<any, any, any, any>, duration: number, opacity: number = 1) {
        target.transition("fade").delay(duration).duration(duration === 0 ? 0 : 150).style("opacity", opacity);
    }

    private renderCells(
        view: IcicleView,
        rects: Map<string, Rect>,
        oldRects: Map<string, Rect>,
        mapping: ViewMapping | null,
        duration: number,
        fading: string | null
    ): d3.Selection<SVGGElement, IcicleCell, SVGGElement, unknown> {
        const s = this.settings;
        const ease = Transition.easeInEaseOutCubic;
        const focusable = () => s.enableRerootOnClick;
        const event = (d: IcicleCell) => ({ node: d.node, info: this.infoFor(d.node, d) });

        // Where a cell is drawn: at the start of the animation (where it was in the previous view), at its end, and,
        // for a cell that leaves, where it would be in the new view.
        const start = (c: IcicleCell) => mapping ? Icicle.mapRect(rects.get(c.key)!, mapping) : rects.get(c.key)!;
        const end = (c: IcicleCell) => rects.get(c.key)!;
        const gone = (c: IcicleCell) => {
            const old = oldRects.get(c.key);
            return !old ? { x: 0, y: 0, width: 0, height: 0 } : mapping ? Icicle.invertRect(old, mapping) : old;
        };

        // A bridge is drawn in the group of the cell it belongs to, so that the two are one shape for hovering,
        // dimming and clicking.
        const bridges: Map<string, IcicleCell[]> = new Map();
        for (const cell of view.cells.filter(c => c.kind === "bridge")) {
            const owner = this.owner(cell);
            if (owner) {
                bridges.set(owner.key, (bridges.get(owner.key) ?? []).concat(cell));
            }
        }

        const cells = this.cellGroup.selectAll<SVGGElement, IcicleCell>("g.cell")
            .data(view.cells.filter(c => c.kind !== "bridge"), (d: IcicleCell) => d.key);

        const entering = cells.enter()
            .append("g")
            .attr("class", "cell")
            // The cell of a group that is expanded or collapsed fades, as its members take its place.
            .style("opacity", (d: IcicleCell) => (mapping || duration === 0) && d.key !== fading ? 1 : 0)
            .on("click", (_e: MouseEvent, d: IcicleCell) => this.click(d))
            .on("keydown", (e: KeyboardEvent, d: IcicleCell) => this.keydown(e, d))
            .on("contextmenu", (e: MouseEvent) => {
                // The context menu is only replaced when the right click zooms out.
                const parent = s.enableRerootOnClick ? this.zoomOutTarget() : null;
                if (parent) {
                    e.preventDefault();
                    this.render(parent);
                }
            })
            .on("mouseover", (e: MouseEvent, d: IcicleCell) => {
                const { node, info } = event(d);
                this.setHoverPath(d);
                s.mouseIn(node, { x: e.clientX, y: e.clientY }, info);
                if (s.enableTooltips && this.tooltip) {
                    this.tooltip.show(e, s.getTooltip(node, info));
                }
            })
            .on("mousemove", (e: MouseEvent, d: IcicleCell) => {
                const { node, info } = event(d);
                s.mouseMove(node, { x: e.clientX, y: e.clientY }, info);
                if (s.enableTooltips && this.tooltip) {
                    this.tooltip.move(e);
                }
            })
            .on("mouseout", (_e: MouseEvent, d: IcicleCell) => {
                const { node, info } = event(d);
                this.clearHoverPath();
                s.mouseOut(node, info);
                if (s.enableTooltips && this.tooltip) {
                    this.tooltip.hide();
                }
            });

        entering.append("g").attr("class", "shape").append("rect").attr("class", "main");
        entering.append("text").attr("class", "label").style("opacity", 0);
        entering.append("text").attr("class", "secondary-label").style("opacity", 0);

        // Cells that enter start where they were in the previous view, or fade in when there is no such place.
        this.setRects(entering.select("rect.main"), (d: IcicleCell) => this.shapeRect(d, start));

        const merged = entering.merge(cells);
        merged.attr("class", (d: IcicleCell) => `cell ${d.kind}`)
            .attr("tabindex", focusable() ? 0 : null)
            .attr("role", focusable() ? "button" : null)
            .attr("aria-label", (d: IcicleCell) => focusable() ? this.ariaLabel(d) : null);
        merged.select("rect.main").style("fill", (d: IcicleCell) => this.colorOf(d));

        const moving = merged.transition("zoom").duration(duration).ease(ease).style("opacity", 1);
        this.setRects(moving.select("rect.main"), (d: IcicleCell) => this.shapeRect(d, end));

        merged.each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            const shape = d3.select(groups[i]).select<SVGGElement>("g.shape");
            const own = shape.selectAll<SVGRectElement, IcicleCell>("rect.bridge")
                .data(bridges.get(d.key) ?? [], (b: IcicleCell) => b.key);
            const added = own.enter().append("rect").attr("class", "bridge");
            this.setRects(added, (b: IcicleCell) => this.shapeRect(b, start));
            const all = added.merge(own).style("fill", this.colorOf(d));
            this.setRects(all.transition("zoom").duration(duration).ease(ease),
                (b: IcicleCell) => this.shapeRect(b, end));
            this.setRects(own.exit<IcicleCell>().transition("zoom").duration(duration).ease(ease).remove(),
                (b: IcicleCell) => this.shapeRect(b, gone));
        });

        // Cells that leave move to where they would be in the new view, or fade out when there is no such place.
        const leaving = cells.exit<IcicleCell>().attr("class", "cell-exit").style("pointer-events", "none");
        leaving.selectAll("text, path").style("opacity", 0);
        const away = leaving.transition("zoom").duration(duration).ease(ease)
            .style("opacity", (d: IcicleCell) => mapping && d.key !== fading ? 1 : 0)
            .remove();
        this.setRects(away.select("rect.main"), (d: IcicleCell) => this.shapeRect(d, gone));
        this.setRects(leaving.selectAll<SVGRectElement, IcicleCell>("rect.bridge")
            .transition("zoom").duration(duration).ease(ease), (b: IcicleCell) => this.shapeRect(b, gone));

        // The hover path reaches a bridge through the cell it belongs to.
        this.cellElements = new Map();
        merged.order().each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            this.cellElements.set(d.key, groups[i]);
            for (const bridge of bridges.get(d.key) ?? []) {
                this.cellElements.set(bridge.key, groups[i]);
            }
        });
        return merged;
    }

    private ariaLabel(d: IcicleCell): string {
        const s = this.settings;
        const info = this.infoFor(d.node, d);
        const group = info.expandedGroup;
        const part = group ? `, ${group.name}: ${group.children.length} nodes` : "";
        const more = d.hiddenLevels ? ", more levels below" : "";
        return `${s.getLabel(d.node, info)}, ${s.getSecondaryLabel(d.node, info)}${part}${more}`;
    }

    /**
     * Does a cell with this drawn height (along the count axis, after the gap) show its label?
     */
    private showsLabel(height: number): boolean {
        return height >= this.settings.fontSize + 2;
    }

    private showsSecondaryLabel(height: number): boolean {
        return height >= this.settings.fontSize + this.secondaryFontSize + 2 + 2 * this.settings.labelPadding;
    }

    /**
     * The length of a cell along one axis once the gap is taken off (see `inset`).
     */
    private insetLength(length: number): number {
        return Math.max(0, length - 2 * Math.min(this.settings.cellGap / 2, Math.max(0, length) / 4));
    }

    /**
     * The room the zigzag and the chevron take from the label line in the horizontal orientation.
     */
    private markRoom(cell: IcicleCell, height: number): number {
        if (!this.horizontal() || height < 10) {
            return 0;
        }
        return (cell.kind === "other" && cell.scale < 1 - 1e-9 ? 20 : 0) + (cell.hiddenLevels ? 8 : 0);
    }

    /**
     * The two label lines of a cell and where they go, in its drawn rectangle.
     */
    private labelsFor(cell: IcicleCell, rect: Rect, info: IcicleCellInfo, marks: number) {
        const s = this.settings;
        const lines = { name: "", secondary: "", x: rect.x + s.labelPadding, nameY: 0, secondaryY: 0 };
        if (cell.kind === "bridge" || !this.showsLabel(rect.height)) {
            return lines;
        }

        const room = rect.width - 2 * s.labelPadding - marks;
        lines.name = this.fitText(s.getLabel(cell.node, info), room, s.fontSize);
        lines.nameY = rect.y + Math.min(s.labelPadding, (rect.height - s.fontSize) / 2) + s.fontSize * 0.8;

        if (lines.name && this.showsSecondaryLabel(rect.height)) {
            lines.secondary = this.fitText(s.getSecondaryLabel(cell.node, info), room, this.secondaryFontSize);
            lines.secondaryY = lines.nameY + 2 + this.secondaryFontSize;
        }
        return lines;
    }

    /**
     * Where the zigzag of a group that is not to scale goes, or null when there is no room for it: at the end of the
     * label line, or at the bottom of a narrow cell in the vertical orientation.
     */
    private scaleMarkPosition(cell: IcicleCell, rect: Rect): string | null {
        const s = this.settings;
        if (cell.kind !== "other" || cell.scale >= 1 - 1e-9) {
            return null;
        }
        if (this.horizontal()) {
            const y = rect.y + Math.min(s.labelPadding + s.fontSize * 0.45, rect.height / 2);
            return rect.height >= 10 && rect.width >= 30
                ? `translate(${rect.x + rect.width - s.labelPadding - 14},${y})`
                : null;
        }
        return rect.width >= 17 && rect.height >= 3 * s.fontSize
            ? `translate(${rect.x + (rect.width - 14) / 2},${rect.y + rect.height - Math.max(5, s.labelPadding)})`
            : null;
    }

    /**
     * Where the chevron of a node with hidden levels goes, or null when there is no room for it: at the far edge,
     * pointing towards the hidden levels.
     */
    private levelMarkerPosition(cell: IcicleCell, rect: Rect): string | null {
        const s = this.settings;
        if (!cell.hiddenLevels || rect.width < 12 || rect.height < 10) {
            return null;
        }
        if (this.horizontal()) {
            const x = rect.x + rect.width - Math.min(s.labelPadding, rect.width / 4) - 2;
            const y = rect.y + Math.min(s.labelPadding + s.fontSize * 0.45, rect.height / 2);
            return `translate(${x},${y}) rotate(0)`;
        }
        const y = rect.y + rect.height - Math.min(s.labelPadding, rect.height / 4) - 2;
        return `translate(${rect.x + rect.width / 2},${y}) rotate(90)`;
    }

    private renderLabels(
        cells: d3.Selection<SVGGElement, IcicleCell, SVGGElement, unknown>,
        rects: Map<string, Rect>,
        duration: number
    ) {
        const s = this.settings;
        const ease = Transition.easeInEaseOutCubic;

        cells.each((d: IcicleCell, i: number, groups: ArrayLike<SVGGElement>) => {
            const g = d3.select(groups[i]);
            const rect = this.inset(rects.get(d.key)!);
            const color = ColorUtils.getReadableColorFor(this.colorOf(d));
            const scaleMark = this.scaleMarkPosition(d, rect);
            const levelMarker = this.levelMarkerPosition(d, rect);
            const marks = this.horizontal() ? (scaleMark ? 20 : 0) + (levelMarker ? 8 : 0) : 0;
            const lines = this.labelsFor(d, rect, this.infoFor(d.node, d), marks);

            const update = (selector: string, text: string, y: number, fontSize: number) => {
                const label = g.select<SVGTextElement>(selector)
                    .style("fill", color)
                    .style("font-size", fontSize + "px");
                const changed = label.text() !== text;
                if (changed) {
                    // A label that changes is only shown once its cell has reached its new size.
                    label.interrupt("fade").style("opacity", 0).text(text);
                }
                label.transition("zoom").duration(duration).ease(ease).attr("x", lines.x).attr("y", y);
                // The inline opacity, which the transitions set, says whether the label is shown already.
                if (changed || label.node()!.style.opacity !== "1") {
                    this.fadeIn(label, duration, text ? 1 : 0);
                }
            };
            update("text.label", lines.name, lines.nameY, s.fontSize);
            update("text.secondary-label", lines.secondary, lines.secondaryY, this.secondaryFontSize);

            this.updateMark(g, "scale-mark", ZIGZAG, scaleMark, color, duration);
            this.updateMark(g, "level-marker", CHEVRON, levelMarker, color, duration);
        });
    }

    /**
     * Draws a mark at the given position in a cell, or removes it when the position is null.
     */
    private updateMark(
        g: d3.Selection<SVGGElement, unknown, null, undefined>,
        name: string,
        path: string,
        position: string | null,
        color: string,
        duration: number
    ) {
        let mark = g.select<SVGPathElement>(`path.${name}`);
        if (position === null) {
            mark.remove();
            return;
        }
        if (mark.empty()) {
            mark = g.append("path")
                .attr("class", name)
                .attr("d", path)
                .attr("transform", position)
                .style("fill", "none")
                .style("stroke-width", 1.5)
                .style("stroke-linecap", "round")
                .style("stroke-linejoin", "round")
                .style("opacity", 0);
        }
        mark.style("stroke", color);
        mark.transition("zoom").duration(duration).ease(Transition.easeInEaseOutCubic).attr("transform", position);
        this.fadeIn(mark, duration, 0.75);
    }

    private setClip() {
        const f = this.frame();
        const levelLength = Math.max(0, f.levelEnd - f.levelStart);
        const countLength = Math.max(0, f.countEnd - f.countStart);
        const rect: Rect = this.horizontal()
            ? { x: f.levelStart, y: f.countStart, width: levelLength, height: countLength }
            : { x: f.countStart, y: f.levelStart, width: countLength, height: levelLength };
        this.clipRect.attr("x", rect.x).attr("y", rect.y).attr("width", rect.width).attr("height", rect.height);
    }

    private renderHeaders(view: IcicleView, columns: Map<number, [number, number]>, duration: number) {
        const s = this.settings;
        const frame = this.frame();
        const half = s.cellGap / 2;
        const thickness = Math.max(0, this.headerSize - s.cellGap);
        const data = view.levels.filter(level => !!s.levelNames[level]);

        const headers = this.headerGroup.selectAll<SVGGElement, number>("g.header")
            .data(data, (level: number) => String(level));
        headers.exit().remove();

        const entering = headers.enter().append("g").attr("class", "header").style("opacity", 0);
        entering.append("rect");
        entering.append("text").style("font-size", this.headerFontSize + "px");

        entering.merge(headers).each((level: number, i: number, groups: ArrayLike<SVGGElement>) => {
            const [start, end] = columns.get(level)!;
            const g = d3.select(groups[i]);
            const isNew = entering.nodes().includes(groups[i]);

            // The tab spans its column (or row) with the same gap as the cells.
            const size = Math.max(0, end - start - s.cellGap);
            const tab: Rect = this.horizontal()
                ? { x: start + half, y: frame.headerStart + half, width: size, height: thickness }
                : { x: frame.headerStart + half, y: start + half, width: thickness, height: size };
            const middle = frame.headerStart + half + (thickness + this.headerFontSize * 0.7) / 2;
            // Rotated a quarter turn in the vertical orientation, reading along its row from the bottom up.
            const transform = this.horizontal()
                ? `translate(${start + half + s.labelPadding},${middle})`
                : `translate(${middle},${end - half - s.labelPadding}) rotate(-90)`;

            const label = g.select("text")
                .text(this.fitText(s.levelNames[level], size - 2 * s.labelPadding, this.headerFontSize, 600));
            const background = g.select("rect").attr("rx", this.radiusOf(tab)).attr("ry", this.radiusOf(tab));

            if (isNew) {
                label.attr("transform", transform);
                background.attr("x", tab.x).attr("y", tab.y).attr("width", tab.width).attr("height", tab.height);
                this.fadeIn(g, duration);
            } else {
                const ease = Transition.easeInEaseOutCubic;
                label.transition("zoom").duration(duration).ease(ease).attr("transform", transform);
                background.transition("zoom").duration(duration).ease(ease)
                    .attr("x", tab.x).attr("y", tab.y).attr("width", tab.width).attr("height", tab.height);
                g.transition("fade").duration(duration).style("opacity", 1);
            }
        });
    }

    // Interaction.

    private click(target: IcicleCell) {
        this.settings.clickCallback(target.node, this.infoFor(target.node, target));

        if (!this.settings.enableRerootOnClick) {
            return;
        }
        if (target.key === this.view?.rootKey) {
            this.zoomOut();
        } else if (target.kind !== "other" || this.settings.enableExpandOther) {
            this.render(target.node);
        }
    }

    /**
     * Makes the parent of the current root the root, if it has one.
     */
    private zoomOut() {
        const parent = this.zoomOutTarget();
        if (parent) {
            this.render(parent);
        }
    }

    /**
     * Where zooming out goes: the parent of the root (for an expanded group, the view it was expanded from), passing
     * nodes without a level, which have no cell to come back to. Null at the root of the data.
     */
    private zoomOutTarget(): DataNode | null {
        let parent = this.layout.groupOf(this.currentRoot)?.parent
            ?? this.records.get(this.currentRoot)?.parent
            ?? null;
        // A unit is not a view of its own: a group of its members goes back to the view of its parent.
        while (parent && this.layout.unitOf(parent)) {
            parent = this.layout.unitOf(parent)!.parent;
        }
        while (parent && parent !== this.root && this.records.get(parent)?.level === null) {
            parent = this.records.get(parent)!.parent;
        }
        return parent;
    }

    private keydown(event: KeyboardEvent, cell: IcicleCell) {
        if (!this.settings.enableRerootOnClick) {
            return;
        }
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.click(cell);
        } else if (event.key === "Escape" || event.key === "Backspace") {
            event.preventDefault();
            this.zoomOut();
        }
    }

    private setHoverPath(cell: IcicleCell) {
        this.clearHoverPath();
        for (let current: IcicleCell | null = cell; current; current = current.parent) {
            const element = this.cellElements.get(current.key);
            if (element) {
                element.classList.add("on-path");
                this.hoverPath.push(element);
            }
        }
        this.svg.classed("hovering", true);
    }

    private clearHoverPath() {
        for (const element of this.hoverPath) {
            element.classList.remove("on-path");
        }
        this.hoverPath = [];
        this.svg?.classed("hovering", false);
    }
}
