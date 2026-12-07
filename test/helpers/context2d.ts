// A 2-D context that writes down what is drawn on it, for tests of the views without a canvas.
import type { Context2DLike } from "pdigger-outdoors-sdk/viz";

/** One call, with the styles it was drawn in. */
export interface Call {
  op: string;
  args: unknown[];
}

/** A 2-D context that records every call; words are half as wide as they are high, a letter each. */
export class RecordingContext {
  readonly calls: Call[] = [];
  canvas: { width: number; height: number } | undefined;
  private state: Record<string, unknown> = {
    strokeStyle: "#000",
    fillStyle: "#000",
    lineWidth: 1,
    globalAlpha: 1,
    font: "10px sans-serif",
    textAlign: "start",
    textBaseline: "alphabetic",
    lineJoin: "miter",
    lineCap: "butt",
  };
  private readonly stack: Record<string, unknown>[] = [];

  constructor(width = 960, height = 540) {
    this.canvas = { width, height };
  }

  /** As the views take it. */
  get ctx(): Context2DLike {
    return this as unknown as Context2DLike;
  }

  /** The calls of one kind. */
  of(op: string): Call[] {
    return this.calls.filter((c) => c.op === op);
  }

  /** The words written, in order. */
  texts(): string[] {
    return this.of("fillText").map((c) => c.args[0] as string);
  }

  private rec(op: string, ...args: unknown[]): void {
    this.calls.push({ op, args });
  }

  save(): void {
    this.stack.push({ ...this.state });
    this.rec("save");
  }
  restore(): void {
    this.state = this.stack.pop() ?? this.state;
    this.rec("restore");
  }
  setTransform(...args: number[]): void {
    this.rec("setTransform", ...args);
  }
  clearRect(...args: number[]): void {
    this.rec("clearRect", ...args);
  }
  beginPath(): void {
    this.rec("beginPath");
  }
  moveTo(x: number, y: number): void {
    this.rec("moveTo", x, y);
  }
  lineTo(x: number, y: number): void {
    this.rec("lineTo", x, y);
  }
  closePath(): void {
    this.rec("closePath");
  }
  arc(...args: number[]): void {
    this.rec("arc", ...args);
  }
  stroke(): void {
    this.rec("stroke", this.state.strokeStyle, this.state.lineWidth, this.state.globalAlpha);
  }
  fill(): void {
    this.rec("fill", this.state.fillStyle, this.state.globalAlpha);
  }
  fillText(text: string, x: number, y: number): void {
    this.rec("fillText", text, x, y, this.state.fillStyle, this.state.font, this.state.textAlign);
  }
  measureText(text: string): { width: number } {
    const size = Number(/([\d.]+)px/.exec(this.state.font as string)?.[1] ?? 10);
    return { width: (text.length * size) / 2 };
  }
  drawImage(...args: unknown[]): void {
    this.rec("drawImage", ...args);
  }

  get strokeStyle(): unknown {
    return this.state.strokeStyle;
  }
  set strokeStyle(v: unknown) {
    this.state.strokeStyle = v;
  }
  get fillStyle(): unknown {
    return this.state.fillStyle;
  }
  set fillStyle(v: unknown) {
    this.state.fillStyle = v;
  }
  get lineWidth(): number {
    return this.state.lineWidth as number;
  }
  set lineWidth(v: number) {
    this.state.lineWidth = v;
  }
  get globalAlpha(): number {
    return this.state.globalAlpha as number;
  }
  set globalAlpha(v: number) {
    this.state.globalAlpha = v;
  }
  get font(): string {
    return this.state.font as string;
  }
  set font(v: string) {
    this.state.font = v;
  }
  get textAlign(): string {
    return this.state.textAlign as string;
  }
  set textAlign(v: string) {
    this.state.textAlign = v;
  }
  get textBaseline(): string {
    return this.state.textBaseline as string;
  }
  set textBaseline(v: string) {
    this.state.textBaseline = v;
  }
  get lineJoin(): string {
    return this.state.lineJoin as string;
  }
  set lineJoin(v: string) {
    this.state.lineJoin = v;
  }
  get lineCap(): string {
    return this.state.lineCap as string;
  }
  set lineCap(v: string) {
    this.state.lineCap = v;
  }
}
