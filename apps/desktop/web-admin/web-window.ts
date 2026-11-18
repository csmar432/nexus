export function getCurrentWindow() {
  return {
    async isFullscreen(): Promise<boolean> {
      return false;
    },
    async onResized(_cb: () => void): Promise<() => void> {
      return () => {};
    },
    async setTheme(_theme: "light" | "dark" | null | undefined): Promise<void> {},
  };
}
