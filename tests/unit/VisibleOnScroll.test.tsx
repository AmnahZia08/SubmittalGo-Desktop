import { createRoot } from "react-dom/client";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VisibleOnScroll } from "@/app/components/VisibleOnScroll";

type IoCallback = IntersectionObserverCallback;

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  callback: IoCallback;
  constructor(callback: IoCallback) {
    this.callback = callback;
    MockIntersectionObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  trigger(isIntersecting: boolean) {
    const entry = {
      isIntersecting,
      target: document.createElement("div"),
    } as unknown as IntersectionObserverEntry;
    this.callback([entry], this as unknown as IntersectionObserver);
  }
}

function inViewRect(): DOMRect {
  return {
    x: 0,
    y: 0,
    top: 10,
    left: 10,
    bottom: 110,
    right: 110,
    width: 100,
    height: 100,
    toJSON() {
      return {};
    },
  } as DOMRect;
}

describe("VisibleOnScroll", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let rectImpl: () => DOMRect;

  beforeEach(() => {
    vi.useFakeTimers();
    MockIntersectionObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    rectImpl = inViewRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => rectImpl(),
    );
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("shows children while intersecting", async () => {
    await act(async () => {
      root.render(
        <VisibleOnScroll placeholder={<div data-testid="ph">ph</div>} hideDelayMs={0}>
          <div data-testid="child">page</div>
        </VisibleOnScroll>,
      );
    });
    expect(host.textContent).toContain("page");
  });

  it("debounces hide so brief leave-view flickers keep children mounted", async () => {
    await act(async () => {
      root.render(
        <VisibleOnScroll placeholder={<div>ph</div>} hideDelayMs={400}>
          <div>page</div>
        </VisibleOnScroll>,
      );
    });

    const io = MockIntersectionObserver.instances[0];
    expect(io).toBeTruthy();

    await act(async () => {
      io!.trigger(false);
    });
    // Still mounted before delay elapses (reorder flicker).
    expect(host.textContent).toContain("page");

    await act(async () => {
      vi.advanceTimersByTime(399);
    });
    expect(host.textContent).toContain("page");

    await act(async () => {
      vi.advanceTimersByTime(2);
    });
    expect(host.textContent).toContain("ph");
    expect(host.textContent).not.toContain("page");
  });

  it("cancels pending hide when the element becomes visible again", async () => {
    await act(async () => {
      root.render(
        <VisibleOnScroll placeholder={<div>ph</div>} hideDelayMs={400}>
          <div>page</div>
        </VisibleOnScroll>,
      );
    });
    const io = MockIntersectionObserver.instances[0]!;

    await act(async () => {
      io.trigger(false);
      vi.advanceTimersByTime(200);
      io.trigger(true);
      vi.advanceTimersByTime(500);
    });
    expect(host.textContent).toContain("page");
  });

  it("keepMountedOnceVisible never unmounts after first show", async () => {
    rectImpl = inViewRect;
    await act(async () => {
      root.render(
        <VisibleOnScroll
          keepMountedOnceVisible
          hideDelayMs={0}
          placeholder={<div>ph</div>}
        >
          <div>page</div>
        </VisibleOnScroll>,
      );
    });
    const io = MockIntersectionObserver.instances[0]!;

    await act(async () => {
      io.trigger(false);
    });
    expect(host.textContent).toContain("page");
    expect(host.textContent).not.toContain("ph");
  });

  it("hides immediately when hideDelayMs is 0 and keepMounted is off", async () => {
    await act(async () => {
      root.render(
        <VisibleOnScroll placeholder={<div>ph</div>} hideDelayMs={0}>
          <div>page</div>
        </VisibleOnScroll>,
      );
    });
    const io = MockIntersectionObserver.instances[0]!;
    await act(async () => {
      io.trigger(false);
    });
    expect(host.textContent).toContain("ph");
  });
});
