import { cropInput, inset } from '../regions';
import { analyze, type Bounds } from '../synoptic/analyze';
import type { AnalysisOptions } from '../synoptic/options';
import type { AnalysisInput, AnalysisResult } from '../synoptic/types';

export interface AnalysisJob {
  id: number;
  input: AnalysisInput;
  options: AnalysisOptions;
  /** 识别范围；缺省时使用全部格点。 */
  domain?: Bounds;
}

export type AnalysisReply = { id: number; result: AnalysisResult } | { id: number; error: string };

self.onmessage = ({ data }: MessageEvent<AnalysisJob>) => {
  let reply: AnalysisReply;
  try {
    const input = data.domain ? cropInput(data.input, data.domain) : data.input;
    const result = analyze(input, { options: data.options, clip: data.domain && inset(data.domain) });
    reply = { id: data.id, result };
  } catch (err) {
    reply = { id: data.id, error: err instanceof Error ? err.message : '识别失败' };
  }
  self.postMessage(reply);
};
