import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { LimitInput, RunLimitsCard } from "./RunLimitsCard";
import { DEFAULT_HARNESS_LIMITS } from "../lib/types";

describe("RunLimitsCard", () => {
  it("commits a step limit clamped to its bounds when the field loses focus", () => {
    const onChange = vi.fn();
    render(<RunLimitsCard limits={DEFAULT_HARNESS_LIMITS} onChange={onChange} />);
    const input = screen.getByLabelText("Steps per turn");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "9000" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_HARNESS_LIMITS, maxSteps: 400 });
    expect(input).toHaveValue("400");
  });
});

describe("LimitInput", () => {
  it("commits a whole-dollar spend cap and names its unit and bounds", () => {
    const onCommit = vi.fn();
    render(<><label htmlFor="cap">Spend cap per thread</label><LimitInput id="cap" value={0} min={0} max={1000} prefix="$" suffix="USD" onCommit={onCommit} /></>);
    const input = screen.getByLabelText("Spend cap per thread");
    expect(input).toHaveAccessibleDescription("USD, 0 to 1000");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(25);
  });
});
