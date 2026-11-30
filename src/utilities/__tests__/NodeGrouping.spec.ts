import { describe, it, expect } from "vitest";
import NodeGrouping from "./../NodeGrouping";

describe("NodeGrouping", () => {
    const count = (n: number) => n;

    it("should group the nodes below the minimum share", () => {
        const result = NodeGrouping.group([50, 40, 5, 3, 2], 100, count, 0.06, Infinity);

        expect(result.kept).toEqual([50, 40]);
        expect(result.grouped).toEqual([5, 3, 2]);
    });

    it("should group the nodes after the maximum number of nodes", () => {
        const result = NodeGrouping.group([50, 40, 5, 3, 2], 100, count, 0, 2);

        expect(result.kept).toEqual([50, 40]);
        expect(result.grouped).toEqual([5, 3, 2]);
    });

    it("should apply both rules together", () => {
        const result = NodeGrouping.group([30, 30, 30, 5, 5], 100, count, 0.1, 2);

        expect(result.kept).toEqual([30, 30]);
        expect(result.grouped).toEqual([30, 5, 5]);
    });

    it("should not form a group of a single node", () => {
        const result = NodeGrouping.group([60, 39, 1], 100, count, 0.05, Infinity);

        expect(result.kept).toEqual([60, 39, 1]);
        expect(result.grouped).toEqual([]);
    });

    it("should not put every node in the group", () => {
        const capped = NodeGrouping.group([4, 3, 3, 2, 1], 100, count, 0.05, 2);
        expect(capped.kept).toEqual([4, 3]);
        expect(capped.grouped).toEqual([3, 2, 1]);

        const uncapped = NodeGrouping.group([4, 3, 3, 2, 1], 100, count, 0.05, Infinity);
        expect(uncapped.kept).toEqual([4, 3, 3, 2, 1]);
        expect(uncapped.grouped).toEqual([]);
    });

    it("should group nothing when both rules are disabled", () => {
        const result = NodeGrouping.group([1, 1, 1], 1000, count, 0, Infinity);

        expect(result.kept).toEqual([1, 1, 1]);
        expect(result.grouped).toEqual([]);
    });
});
