import DataNode, { DataNodeLike } from "./../../DataNode";

export default class IciclePreprocessor {
    /**
     * Converts the given node-like structure into DataNode objects, without changing it. Ids are kept as given, 0
     * included; a node without an id gets one above the largest id in the data, so that it collides with none. Missing
     * names and extra objects are filled in.
     *
     * @param node The root of the node-like structure.
     */
    public preprocessData(node: DataNodeLike): DataNode {
        let next = this.largestId(node) + 1;

        const convert = (n: DataNodeLike): DataNode => new DataNode(
            n.id ?? next++,
            n.name || "",
            (n.children ?? []).map(convert),
            n.count,
            n.selfCount,
            n.extra || {}
        );

        return convert(node);
    }

    private largestId(node: DataNodeLike): number {
        return (node.children ?? []).reduce(
            (max: number, child: DataNodeLike) => Math.max(max, this.largestId(child)),
            Number.isFinite(node.id) ? node.id! : 0
        );
    }
}
