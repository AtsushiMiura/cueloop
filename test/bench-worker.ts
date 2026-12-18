import { benchmark, maskSynthetic } from '../src/benchmark.ts';
export default {
  async scheduled(c, e) {
    if (
      maskSynthetic(
        'a@example.test https://example.test/a',
        '氏名：架空 一郎、個人ID:12345、090-0000-0000',
      ) !== '[EMAIL] [URL]\n[ID]、[ID]、[PHONE]'
    )
      throw Error('mask');
    function mock(input, signal) {
      signal.throwIfAborted();
      if (!input || input.includes('fixture')) throw Error('input');
      return {
        answers: {
          gate_verdict: {
            choice: 'ask_human',
            confidence: 1,
            probabilities: { ask_human: 1, return_for_more_info: 0, likely_duplicate_or_muted: 0 },
          },
          suspected_missing_category: {
            choice: 'none',
            confidence: 1,
            probabilities: {
              deadline: 0,
              owner: 0,
              scope: 0,
              source_version: 0,
              purpose: 0,
              other: 0,
              none: 1,
            },
          },
        },
      };
    }
    await benchmark({
      ...e,
      BENCH_RUN: 'fixture',
      BENCH_UNTIL: String(Date.now() + 5000),
      PROJECT: 'test',
      AI: {
        async run(_, body, options) {
          return mock(body.state, options.signal);
        },
      },
      GCP: {
        async fetch(_, init) {
          return Response.json(mock(JSON.parse(init.body).input, init.signal));
        },
      },
    });
  },
};
