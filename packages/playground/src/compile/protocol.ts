export interface CompileRequest {
  id: number;
  code: string;
}

export interface Problem {
  message: string;
  line?: number;
  col?: number;
}

export interface CompileSuccess {
  id: number;
  ok: true;
  project: Uint8Array;
  warnings: string[];
}

export interface CompileFailure {
  id: number;
  ok: false;
  problems: Problem[];
}

export type CompileResult = CompileSuccess | CompileFailure;
