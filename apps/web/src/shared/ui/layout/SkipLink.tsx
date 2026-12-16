export function SkipLink() {
  return (
    <a
      className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-(--z-tooltip) focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-sm"
      href="#main-content"
      onClick={(event) => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
          return;
        const main = document.getElementById("main-content");
        if (!main) return;
        // Native fragment visits have no router history index for blocked Back navigations.
        event.preventDefault();
        main.focus({ preventScroll: true });
        main.scrollIntoView({ block: "start" });
      }}
    >
      メインコンテンツへスキップ
    </a>
  );
}
