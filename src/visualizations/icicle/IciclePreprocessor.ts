import DataNode, { DataNodeLike } from "./../../DataNode";

export default class IciclePreprocessor {
    private static idCounter: number = 0;

    /**
     * Converts the given node-like structure into DataNode objects. Missing ids, names and extra objects are filled in.
     *
     * @param node The root of the node-like structure.
     */
    public preprocessData(node: DataNodeLike): DataNode {
        const children: DataNode[] = [];

        if (node.children) {
            for (const child of node.children) {
                children.push(this.preprocessData(child));
            }
        }

        return new DataNode(
            node.id || ++IciclePreprocessor.idCounter,
            node.name || "",
            children,
            node.count,
            node.selfCount,
            node.extra || {}
        );
    }
}
