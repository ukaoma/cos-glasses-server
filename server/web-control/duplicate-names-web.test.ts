/**
 * Round two blocker (2026-12-04): c230551b declared a second `function refreshWords` in app.js's main scope. The later
 * declaration won, so Today's own refreshWords(v) (the summary answer's message) was replaced and every Today Refresh
 * read "Updated just now. Refresh [object Object]". Tests slice one declaration at a time and could not see it. This one
 * parses app.js, shell.js, theme.js and every pane with TypeScript's parser and fails on any name declared twice as a
 * function in one scope, or declared both as a function and as a var, let, const or class in that scope.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const HERE = dirname(fileURLToPath(import.meta.url))
const FILES = ['app.js', 'shell.js', 'theme.js', ...readdirSync(join(HERE, 'panes')).filter(f => f.endsWith('.js')).map(f => 'panes/' + f)]

/** Every clash in one script: "name (line a, line b)". A function scope's var names count with its function names;
 *  block-scoped declarations (let, const, class, and a function in a block) count with their own block. */
export function clashes(src: string, file = 'x.js'): string[] {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const line = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const out: string[] = []
  type Scope = { fns: Map<string, number>; others: Map<string, number> }
  const fresh = (): Scope => ({ fns: new Map(), others: new Map() })
  const note = (s: Scope, kind: 'fn' | 'other', name: string, at: number) => {
    if (kind === 'fn') {
      if (s.fns.has(name)) out.push(`${file}: function ${name} (line ${s.fns.get(name)}, line ${at})`)
      else if (s.others.has(name)) out.push(`${file}: ${name} is a var and a function (line ${s.others.get(name)}, line ${at})`)
      s.fns.set(name, at)
    } else {
      if (s.fns.has(name)) out.push(`${file}: ${name} is a function and a var (line ${s.fns.get(name)}, line ${at})`)
      if (!s.others.has(name)) s.others.set(name, at)
    }
  }
  const names = (b: ts.BindingName, f: (n: ts.Identifier) => void) => {
    if (ts.isIdentifier(b)) f(b)
    else b.elements.forEach(e => { if (!ts.isOmittedExpression(e)) names(e.name, f) })
  }
  // fnScope: the nearest function (or file) scope, where var and that body's own function declarations live.
  const walk = (node: ts.Node, fnScope: Scope, block: Scope, top: boolean) => {
    if (ts.isFunctionDeclaration(node) && node.name) note(top ? fnScope : block, 'fn', node.name.text, line(node))
    if (ts.isClassDeclaration(node) && node.name) note(block, 'other', node.name.text, line(node))
    if (ts.isVariableStatement(node)) {
      const flags = node.declarationList.flags, scoped = flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)
      node.declarationList.declarations.forEach(d => names(d.name, id => note(scoped ? block : fnScope, 'other', id.text, line(d))))
    }
    if (ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclarationBase).body) {
      const body = (node as ts.FunctionLikeDeclarationBase).body!, inner = fresh()
      ;(node as ts.FunctionLikeDeclarationBase).parameters.forEach(p => names(p.name, id => inner.others.set(id.text, line(p))))
      if (ts.isBlock(body)) body.statements.forEach(st => walk(st, inner, inner, true))
      else walk(body, inner, inner, false)
      return
    }
    if (ts.isBlock(node) || ts.isCaseBlock(node)) {
      const b = fresh()
      ts.forEachChild(node, c => walk(c, fnScope, b, false))
      return
    }
    ts.forEachChild(node, c => walk(c, fnScope, block, false))
  }
  const file0 = fresh()
  sf.statements.forEach(st => walk(st, file0, file0, true))
  return out
}

describe('no name is declared twice in one scope (round two blocker)', () => {
  it('app.js, shell.js, theme.js and every pane', () => {
    const all = FILES.flatMap(f => clashes(readFileSync(join(HERE, f), 'utf8'), f))
    expect(all).toEqual([])
  })
  it('the check itself sees the blocker: a second refreshWords in one scope, and a var that is also a function', () => {
    expect(clashes('(function(){ function refreshWords(v) {} function a() {} function refreshWords(rest, mid) {} })()')).toEqual(['x.js: function refreshWords (line 1, line 1)'])
    expect(clashes('(function(){\nvar go = 1;\nfunction go() {}\n})()')).toEqual(['x.js: go is a var and a function (line 2, line 3)'])
    // Not clashes: the same name in two different functions, a parameter, a var declared twice (two loops), a block's own.
    expect(clashes('(function(){ function a(){ function x(){} } function b(){ function x(){} } function c(x){ var i; var i; { let y; } { let y; } } })()')).toEqual([])
  })
})
