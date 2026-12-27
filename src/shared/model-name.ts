/**
 * One spelling for a model, however a provider writes it: "Claude Opus 5.6 (High)" and
 * "anthropic/claude-opus-5.6" both become "claude-opus5-6". Sizes stay, since they matter.
 */
export function plainName(model: string): string {
  return model.toLowerCase().split('/').at(-1)!
    .replace(/\(.*?\)/g, '')
    .replace(/_(none|minimal|low|medium|high|xhigh|max|unknown|thinking|\d+k)\b.*$/, '') // Effort levels, as Epoch AI writes them.
    .replace(/(\d)\.(\d+b\b)/g, '$1p$2') // So the size in "qwen3:1.7b" isn't read as a version.
    .trim().replace(/[\s_.:]+/g, '-')
    .replace(/^nvidia-/, '')
    .replace(/-(fp|bf|q|iq)\d.*$/, '') // Compression, like "q4_K_M".
    .replace(/-(20\d\d-?\d\d-?\d\d|\d\d-20\d\d|\d{4})(?=-|$)/g, '')
    .replace(/-(preview|latest|instruct|it|chat|exp|free|gguf|thinking|reasoning|beta|nvfp4)(?=-|$)/g, '')
    .replace(/-a\d+b(?=-|$)|-\d+b-\d+e(?=-|$)/g, '') // How much of the model is active at once.
    .replace(/-+/g, '-').replace(/^-|-$/g, '')
    .replace(/([a-z])-(?=\d)/g, '$1')
    .replace(/(\d)-0(?=-|$)/g, '$1') // 4.0 is 4.
}

/** Splits off the version, so "claude-opus5-6" is version 5.6 of "claude-opus#". */
export function lineOf(name: string): { line: string; version: number[] } {
  let version: number[] = []
  const line = name.replace(/(?<![\d-]|\d-)\d+(-\d+)*(?![\da-z])/, (digits) => {
    version = digits.split('-').map(Number)
    return '#'
  })
  return { line, version }
}
