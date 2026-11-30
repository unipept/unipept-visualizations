export interface NodeGroups<T> {
    /**
     * The nodes that keep a place of their own, in the order in which they were given.
     */
    kept: T[];

    /**
     * The nodes that are merged into one group, in the order in which they were given. Empty when no group is formed.
     */
    grouped: T[];
}

export default class NodeGrouping {
    /**
     * Splits a list of sibling nodes into the nodes that keep a place of their own and the nodes that are merged into
     * one "other" group. A node goes into the group when its share of the total is below `minShare`, or when
     * `maxNodes` nodes come before it in the list. A group of a single node is not formed: it would take the same room
     * as that node and hide its name, so the node keeps its own place. A group of every node is not formed either:
     * when every node would go into the group, the first `maxNodes` nodes (at least one) keep their place, and with
     * no maximum no group is formed.
     *
     * The function does not depend on the node type, so that every hierarchical visualization can group in the same
     * way.
     *
     * @param nodes The siblings, in the order in which they are drawn.
     * @param total The count the share of a node is computed against, normally the count of the parent.
     * @param count Returns the count of a node.
     * @param minShare Nodes with a share of the total below this value are grouped. 0 disables this rule.
     * @param maxNodes The maximum number of nodes that keep a place of their own. Infinity disables this rule.
     */
    public static group<T>(
        nodes: T[],
        total: number,
        count: (node: T) => number,
        minShare: number,
        maxNodes: number
    ): NodeGroups<T> {
        const kept: T[] = [];
        const grouped: T[] = [];

        nodes.forEach((node: T, index: number) => {
            const tooSmall = total > 0 && count(node) / total < minShare;
            if (tooSmall || index >= maxNodes) {
                grouped.push(node);
            } else {
                kept.push(node);
            }
        });

        if (grouped.length < 2) {
            return { kept: nodes.slice(), grouped: [] };
        }

        // A group never holds every node: the first ones keep their place, up to the maximum number of nodes.
        if (kept.length === 0) {
            const count = Math.max(1, maxNodes);
            if (count >= nodes.length - 1) {
                return { kept: nodes.slice(), grouped: [] };
            }
            return { kept: nodes.slice(0, count), grouped: nodes.slice(count) };
        }

        return { kept, grouped };
    }
}
