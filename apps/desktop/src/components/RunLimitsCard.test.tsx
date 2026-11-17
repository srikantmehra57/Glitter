import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RunLimitsCard } from "./RunLimitsCard";
import { DEFAULT_HARNESS_LIMITS } from "../lib/types";

describe("RunLimitsCard", () => {
  it("commits the thread spend cap as a whole-dollar amount", () => {
    const onSpendCapChange = vi.fn();
    render(<RunLimitsCard limits={DEFAULT_HARNESS_LIMITS} onChange={() => {}} spendCapUsd={0} onSpendCapChange={onSpendCapChange} />);
    const input = screen.getByLabelText("Thread spend cap");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "25" } });
    fireEvent.blur(input);
    expect(onSpendCapChange).toHaveBeenCalledWith(25);
    expect(screen.getByText(/unpriced models and the CLI are not counted/)).toBeInTheDocument();
  });
});
