import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConflictHunks } from "./ConflictHunks";

const TEXT = "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> side\n";

describe("ConflictHunks", () => {
  it("renders nothing without markers", () => {
    const { container } = render(<ConflictHunks path="a.txt" text="clean\n" onResolve={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("offers ours/theirs/both per hunk and reports the choice", () => {
    const onResolve = vi.fn();
    render(<ConflictHunks path="a.txt" text={TEXT} onResolve={onResolve} />);
    fireEvent.click(screen.getByRole("button", { name: "Keep ours for conflict 1 of a.txt" }));
    expect(onResolve).toHaveBeenCalledWith("a.txt", 0, "ours");
    fireEvent.click(screen.getByRole("button", { name: "Keep theirs for conflict 1 of a.txt" }));
    expect(onResolve).toHaveBeenCalledWith("a.txt", 0, "theirs");
    fireEvent.click(screen.getByRole("button", { name: "Keep both for conflict 1 of a.txt" }));
    expect(onResolve).toHaveBeenCalledWith("a.txt", 0, "both");
  });

  it("disables the choices while busy", () => {
    render(<ConflictHunks path="a.txt" text={TEXT} busy onResolve={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Keep ours for conflict 1 of a.txt" })).toBeDisabled();
  });
});
