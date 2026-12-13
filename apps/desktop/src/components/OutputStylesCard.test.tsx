import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OutputStylesCard } from "./OutputStylesCard";

describe("OutputStylesCard", () => {
  it("adds a style, uses it, and clears it", () => {
    const onChange = vi.fn();
    const onChoose = vi.fn();
    render(<OutputStylesCard styles={[]} onChange={onChange} onChoose={onChoose} />);
    fireEvent.change(screen.getByLabelText("Output style name"), { target: { value: "Concise" } });
    fireEvent.change(screen.getByLabelText("Output style instructions"), { target: { value: "Keep answers under 120 words." } });
    fireEvent.click(screen.getByRole("button", { name: "Add output style" }));
    expect(onChange).toHaveBeenCalledWith([{ name: "Concise", instructions: "Keep answers under 120 words." }]);
  });

  it("refuses a duplicate name and an unnamed style", () => {
    const onChange = vi.fn();
    render(<OutputStylesCard styles={[{ name: "Concise", instructions: "Short." }]} onChange={onChange} onChoose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Output style name"), { target: { value: "concise" } });
    fireEvent.change(screen.getByLabelText("Output style instructions"), { target: { value: "Also short." } });
    fireEvent.click(screen.getByRole("button", { name: "Add output style" }));
    expect(screen.getByRole("alert")).toHaveTextContent("already used");
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Output style name"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Add output style" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Name the output style");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows the chosen style as in use and clears it", () => {
    const onChoose = vi.fn();
    const onChange = vi.fn();
    render(<OutputStylesCard styles={[{ name: "Concise", instructions: "Short." }]} chosenId="Concise" onChange={onChange} onChoose={onChoose} />);
    expect(screen.getByText("In use")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use output style Concise" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear output style" }));
    expect(onChoose).toHaveBeenCalledWith(undefined);
  });

  it("clears the choice when the chosen style is removed", () => {
    const onChoose = vi.fn();
    const onChange = vi.fn();
    render(<OutputStylesCard styles={[{ name: "Concise", instructions: "Short." }]} chosenId="Concise" onChange={onChange} onChoose={onChoose} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove output style Concise" }));
    expect(onChange).toHaveBeenCalledWith([]);
    expect(onChoose).toHaveBeenCalledWith(undefined);
  });
});
