import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { OutputStylePicker } from "./OutputStylePicker";

describe("OutputStylePicker", () => {
  it("renders nothing without styles", () => {
    const { container } = render(<OutputStylePicker styles={[]} onChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the app-wide fallback on the Default row", () => {
    render(<OutputStylePicker styles={["Concise", "Teaching"]} fallbackId="Concise" onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Output style/ })).toHaveTextContent("Concise");
  });

  it("choosing Default clears the per-thread choice", () => {
    const onChange = vi.fn();
    render(<OutputStylePicker styles={["Concise", "Teaching"]} chosenId="Teaching" fallbackId="Concise" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Output style/ }));
    fireEvent.click(screen.getByRole("option", { name: /Default · Concise/ }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("choosing a style writes this thread only", () => {
    const onChange = vi.fn();
    render(<OutputStylePicker styles={["Concise", "Teaching"]} fallbackId="Concise" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Output style/ }));
    fireEvent.click(screen.getByRole("option", { name: /Teaching/ }));
    expect(onChange).toHaveBeenCalledWith("Teaching");
  });
});
