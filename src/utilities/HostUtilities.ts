import Tooltip from "./Tooltip";

/**
 * What a visualization still runs for an element (such as a resize observer), stopped when the element is cleared.
 */
const teardowns: WeakMap<HTMLElement, () => void> = new WeakMap();

export default class HostUtilities {
    /**
     * Empties the element a visualization renders in, so that constructing a visualization on an element that already
     * holds one replaces it instead of adding a second one next to it.
     *
     * The tooltip is taken down along with the contents. Removing the node the pointer is over does not fire a
     * mouseout on it, so the handler that would normally hide the tooltip never runs and it is left on screen
     * describing something that no longer exists. Clearing and hiding therefore belong together, which is why every
     * visualization goes through here rather than emptying its element itself.
     *
     * Whatever a visualization registered with `onClear` for the element is stopped as well.
     *
     * @param element The element the visualization is rendered in.
     * @param tooltipContainer The tooltip container of the visualization, as configured in its settings.
     */
    public static clear(element: HTMLElement, tooltipContainer: HTMLElement | string | null = null): void {
        Tooltip.hideFor(element, tooltipContainer);

        const teardown = teardowns.get(element);
        teardowns.delete(element);
        teardown?.();

        element.innerHTML = "";
    }

    /**
     * Registers what has to stop when the element is cleared for the next visualization. Replaces an earlier
     * registration for the same element.
     */
    public static onClear(element: HTMLElement, teardown: () => void): void {
        teardowns.set(element, teardown);
    }

    /**
     * Withdraws a registration made with `onClear`, if it is still the one for the element.
     */
    public static offClear(element: HTMLElement, teardown: () => void): void {
        if (teardowns.get(element) === teardown) {
            teardowns.delete(element);
        }
    }
}
