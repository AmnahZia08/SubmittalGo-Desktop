import { createRoot } from "react-dom/client";
import { act } from "react";
import { describe, expect, it } from "vitest";
import { useBodyScrollLock } from "@/app/lib/useBodyScrollLock";

function Harness({ active }: { active: boolean }) {
  useBodyScrollLock(active);
  return null;
}

describe("useBodyScrollLock", () => {
  it("locks body overflow while active and restores on unmount", async () => {
    document.body.style.overflow = "auto";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<Harness active />);
    });
    expect(document.body.style.overflow).toBe("hidden");

    await act(async () => {
      root.render(<Harness active={false} />);
    });
    expect(document.body.style.overflow).toBe("auto");

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("supports nested locks without restoring early", async () => {
    document.body.style.overflow = "";
    const a = document.createElement("div");
    const b = document.createElement("div");
    document.body.append(a, b);
    const rootA = createRoot(a);
    const rootB = createRoot(b);

    await act(async () => {
      rootA.render(<Harness active />);
      rootB.render(<Harness active />);
    });
    expect(document.body.style.overflow).toBe("hidden");

    await act(async () => {
      rootA.render(<Harness active={false} />);
    });
    expect(document.body.style.overflow).toBe("hidden");

    await act(async () => {
      rootB.render(<Harness active={false} />);
    });
    expect(document.body.style.overflow).toBe("");

    await act(async () => {
      rootA.unmount();
      rootB.unmount();
    });
    a.remove();
    b.remove();
  });
});
