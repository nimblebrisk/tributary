import { describe, expect, it } from 'vitest'
import { lineOf, plainName } from '@shared/model-name'
import results from '@shared/model-ratings.json'
import { suggest } from '@shared/ratings'
import { SKILLS, type ProviderKind } from '@shared/types'

const digits = (model: string, kind: ProviderKind = 'openrouter'): string => {
  const { strengths } = suggest(kind, model)
  return SKILLS.map((skill) => strengths[skill]).join('')
}
const basis = (model: string): string => suggest('openrouter', model).basis

describe('results file', () => {
  it('has a rating from 1 to 5 for every kind of work but quick jobs', () => {
    expect([...results.order, 'quick'].toSorted()).toEqual([...SKILLS].toSorted())
    expect(Object.keys(results.ratings).length).toBeGreaterThan(300)
    for (const [name, rating] of Object.entries(results.ratings)) {
      expect(rating, name).toMatch(/^[1-5]{5}$/)
      expect(plainName(name)).toBe(name)
    }
  })
  it('doesn’t let tiny models check anyone’s work', () => {
    const tiny = Object.keys(results.ratings).filter((name) => /(^|[^\dp])[0-4](p\d+)?b(-|$)/.test(name))
    expect(tiny.length).toBeGreaterThan(5)
    for (const name of tiny) expect(suggest('ollama', name).strengths.coding, name).toBeLessThan(3)
  })
})

describe('finding a model', () => {
  it('knows a model by any provider’s name for it', () => {
    const same = [
      ['claude-opus-5-6', 'anthropic/claude-opus-5.6', 'Claude Opus 5.6 (Medium)', 'claude-opus-5-6_max', 'anthropic/claude-opus-5-6-fast'],
      ['gemini-3-pro', 'models/gemini-3-pro-preview', 'google/gemini-3-pro-preview'],
      ['gpt-oss:20b', 'openai/gpt-oss-20b:free', 'gpt-oss-20b'],
      ['llama3.1:8b-instruct-q4_K_M', 'meta-llama/llama-3.1-8b-instruct', 'Llama 3.1 8B Instruct'],
      ['qwen3.5:35b', 'Qwen3.5-35B-A3B'], ['claude-haiku-4-5', 'claude-haiku-4-5-20251001'],
      ['deepseek-v4.1-flash', 'opencode/deepseek-v4.1-flash-free']
    ]
    for (const names of same) {
      expect(names.map(basis), names[0]).toEqual(names.map(() => 'tested'))
      expect(new Set(names.map((name) => digits(name))).size, names[0]).toBe(1)
    }
  })
  it('doesn’t mix up different models', () => {
    // A small model made from R1, not R1 itself. Ollama's "latest" is one of those too.
    expect([basis('deepseek/deepseek-r1'), basis('deepseek-r1:8b'), basis('deepseek-r1:latest')]).toEqual(['tested', 'guess', 'guess'])
    // Version 3 with 8 billion parameters, not version 3.8. And a size of 1.7, not version 3.1.
    expect(lineOf(plainName('qwen3:8b'))).toEqual({ line: 'qwen#-8b', version: [3] })
    expect(lineOf(plainName('qwen3.8:27b'))).toEqual({ line: 'qwen#-27b', version: [3, 8] })
    expect(lineOf(plainName('qwen3:1.7b'))).toEqual({ line: 'qwen#-1p7b', version: [3] })
  })
  it('uses the version before when a model is too new, but never a later one', () => {
    expect(basis('claude-opus-5-7')).toBe('earlier')
    expect(digits('claude-opus-5-7')).toBe(digits('claude-opus-5-6'))
    expect(basis('claude-opus-1')).toBe('guess')
  })
  it('guesses from size and purpose otherwise', () => {
    // In order: coding, reasoning, math, writing, knowledge, quick.
    expect(SKILLS).toEqual(['coding', 'reasoning', 'math', 'writing', 'knowledge', 'quick'])
    expect(digits('nobody/unheard-of')).toBe('433332')
    expect(digits('nobody/unheard-of-flash')).toBe('333235')
    expect(digits('unheard-of:70b')).toBe('333232')
    expect(digits('unheard-of:7b')).toBe('222125')
    expect(digits('unheard-of:1.7b')).toBe('111114')
    expect(digits('unheard-of:latest')).toBe('222125')
    expect(digits('unheard-of-coder:30b')).toBe('433232')
  })
  it('sends agents few quick jobs, and trusts them with code', () => {
    expect(digits('opencode/unheard-of', 'opencode')).toBe('433331')
    expect(digits('opencode/unheard-of-flash', 'opencode')).toBe('433231')
    expect(digits('ollama/unheard-of:1.7b', 'opencode')).toBe('111111')
    expect(digits('claude-opus-5-6', 'kilo')).toBe(digits('claude-opus-5-6').replace(/.$/, '1'))
  })
})
