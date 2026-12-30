import { BREAK, CONTINUE, RETURN, AWAIT } from '../share/const.ts'
import { hoist, pattern, ForXHandler } from './helper.ts'
import { getAsyncIterator } from '../share/util.ts'
import Scope from '../scope/index.ts'
import evaluate from './index.ts'
import * as acorn from 'acorn'

export function* ExpressionStatement(node: acorn.ExpressionStatement, scope: Scope) {
  yield* evaluate(node.expression, scope)
}

export interface LabelOptions {
  label?: string
}

export interface BlockOptions {
  invasived?: boolean
  hoisted?: boolean
}

export function* BlockStatement(
  block: acorn.BlockStatement | acorn.StaticBlock,
  scope: Scope,
  options: BlockOptions & LabelOptions = {},
) {
  const {
    invasived = false,
    hoisted = false,
  } = options

  const subScope = invasived ? scope : new Scope(scope)

  if (!hoisted) {
    yield* hoist(block, subScope, { onlyBlock: true })
  }

  for (let i = 0; i < block.body.length; i++) {
    const result = yield* evaluate(block.body[i], subScope)
    if (result === BREAK) {
      if (result.LABEL && result.LABEL === options.label) {
        // only labeled break to current block statement doesn't bubble up the result
        break
      }
      return result
    }
    if (result === CONTINUE || result === RETURN) {
      return result
    }
  }
}

export function* EmptyStatement(): IterableIterator<any> {
  // No operation here
}

export function* DebuggerStatement(): IterableIterator<any> {
  debugger
}

export function* ReturnStatement(node: acorn.ReturnStatement, scope: Scope) {
  RETURN.RES = node.argument ? (yield* evaluate(node.argument, scope)) : undefined
  return RETURN
}

export function* BreakStatement(node: acorn.BreakStatement) {
  BREAK.LABEL = node.label?.name
  return BREAK
}

export function* ContinueStatement(node: acorn.ContinueStatement) {
  CONTINUE.LABEL = node.label?.name
  return CONTINUE
}

export function* LabeledStatement(node: acorn.LabeledStatement, scope: Scope) {
  const label = node.label.name
  if (node.body.type === 'WhileStatement') {
    return yield* WhileStatement(node.body, scope, { label })
  }
  if (node.body.type === 'DoWhileStatement') {
    return yield* DoWhileStatement(node.body, scope, { label })
  }
  if (node.body.type === 'ForStatement') {
    return yield* ForStatement(node.body, scope, { label })
  }
  if (node.body.type === 'ForInStatement') {
    return yield* ForInStatement(node.body, scope, { label })
  }
  if (node.body.type === 'ForOfStatement') {
    return yield* ForOfStatement(node.body, scope, { label })
  }
  if (node.body.type === 'BlockStatement') {
    return yield* BlockStatement(node.body, scope, { label })
  }
  if (node.body.type === 'WithStatement') {
    return yield* WithStatement(node.body, scope, { label })
  }
  if (node.body.type === 'IfStatement') {
    return yield* IfStatement(node.body, scope, { label })
  }
  if (node.body.type === 'SwitchStatement') {
    return yield* SwitchStatement(node.body, scope, { label })
  }
  if (node.body.type === 'TryStatement') {
    return yield* TryStatement(node.body, scope, { label })
  }
  throw new SyntaxError(`${node.body.type} cannot be labeled`)
}

export function* WithStatement(node: acorn.WithStatement, scope: Scope, options: LabelOptions = {}) {
  const withScope = new Scope(scope)
  withScope.with(yield* evaluate(node.object, scope))
  const result = yield* evaluate(node.body, withScope)
  if (result === BREAK) {
    if (result.LABEL && result.LABEL === options.label) {
      // only labeled break to current with statement doesn't bubble up the result
      return
    }
    return result
  }
  if (result === CONTINUE || result === RETURN) {
    return result
  }
}

export function* IfStatement(node: acorn.IfStatement, scope: Scope, options: LabelOptions = {}) {
  let result

  if (yield* evaluate(node.test, scope)) {
    result = yield* evaluate(node.consequent, scope)
  } else {
    result = yield* evaluate(node.alternate, scope)
  }

  if (result === BREAK) {
    if (result.LABEL && result.LABEL === options.label) {
      // only labeled break to current if statement doesn't bubble up the result
      return
    }
    return result
  }
  if (result === CONTINUE || result === RETURN) {
    return result
  }
}

export function* SwitchStatement(node: acorn.SwitchStatement, scope: Scope, options: LabelOptions = {}) {
  const discriminant = yield* evaluate(node.discriminant, scope)

  // Per ECMAScript spec, first check all case clauses for a match,
  // then fall back to default only if no case matched
  let matched = false
  let defaultIndex = -1
  for (let i = 0; i < node.cases.length; i++) {
    const eachCase = node.cases[i]
    if (!eachCase.test) {
      defaultIndex = i
    } else if (
      !matched
      && (yield* evaluate(eachCase.test, scope)) === discriminant
    ) {
      matched = true
      defaultIndex = -1 // a case matched, ignore default
    }
    if (matched) {
      const result = yield* SwitchCase(eachCase, scope)
      if (result === BREAK) {
        if (result.LABEL === options.label) {
          break
        }
        return result
      }
      if (result === CONTINUE || result === RETURN) {
        return result
      }
    }
  }

  // No case matched, fall through from default if present
  if (!matched && defaultIndex !== -1) {
    for (let i = defaultIndex; i < node.cases.length; i++) {
      const result = yield* SwitchCase(node.cases[i], scope)
      if (result === BREAK) {
        if (result.LABEL === options.label) {
          break
        }
        return result
      }
      if (result === CONTINUE || result === RETURN) {
        return result
      }
    }
  }
}

export function* SwitchCase(node: acorn.SwitchCase, scope: Scope) {
  for (let i = 0; i < node.consequent.length; i++) {
    const result = yield* evaluate(node.consequent[i], scope)
    if (result === BREAK || result === CONTINUE || result === RETURN) {
      return result
    }
  }
}

export function* ThrowStatement(node: acorn.ThrowStatement, scope: Scope) {
  throw yield* evaluate(node.argument, scope)
}

export function* TryStatement(node: acorn.TryStatement, scope: Scope, options: LabelOptions = {}) {
  let result
  // stays false only when a generator is closed by return() while paused in try or catch
  let settled = false

  try {
    try {
      result = yield* BlockStatement(node.block, scope)
    } catch (err) {
      if (!node.handler) {
        throw err
      }
      const subScope = new Scope(scope)
      const param = node.handler.param
      if (param) {
        if (param.type === 'Identifier') {
          const name = param.name
          subScope.catch(name, err)
        } else {
          yield* pattern(param, subScope, { kind: 'let', feed: err })
        }
      }
      result = yield* CatchClause(node.handler, subScope)
    }
    settled = true
  } catch (err) {
    settled = true
    throw err
  } finally {
    if (node.finalizer) {
      // RETURN, BREAK and CONTINUE are shared, so code in the finalizer can overwrite
      // the value or label of the pending completion
      const returnValue = RETURN.RES
      const breakLabel = BREAK.LABEL
      const continueLabel = CONTINUE.LABEL
      const finalResult = yield* BlockStatement(node.finalizer, scope)
      if (settled && (finalResult === BREAK || finalResult === CONTINUE || finalResult === RETURN)) {
        // an abrupt finalizer replaces the completion of try and catch, including an error
        if (finalResult === BREAK && finalResult.LABEL && finalResult.LABEL === options.label) {
          // only labeled break to current try statement doesn't bubble up the result
          return
        }
        return finalResult
      }
      // a finalizer that completes normally keeps the completion of try and catch
      RETURN.RES = returnValue
      BREAK.LABEL = breakLabel
      CONTINUE.LABEL = continueLabel
    }
  }

  if (result === BREAK) {
    if (result.LABEL && result.LABEL === options.label) {
      // only labeled break to current try statement doesn't bubble up the result
      return
    }
    return result
  }
  if (result === CONTINUE || result === RETURN) {
    return result
  }
}

export function* CatchClause(node: acorn.CatchClause, scope: Scope) {
  return yield* BlockStatement(node.body, scope, { invasived: true })
}

export function* WhileStatement(node: acorn.WhileStatement, scope: Scope, options: LabelOptions = {}) {
  while (yield* evaluate(node.test, scope)) {
    const result = yield* evaluate(node.body, scope)
    if (result === BREAK) {
      if (result.LABEL === options.label) {
        break
      }
      return result
    } else if (result === CONTINUE) {
      if (result.LABEL === options.label) {
        continue
      }
      return result
    } else if (result === RETURN) {
      return result
    }
  }
}

export function* DoWhileStatement(node: acorn.DoWhileStatement, scope: Scope, options: LabelOptions = {}) {
  do {
    const result = yield* evaluate(node.body, scope)
    if (result === BREAK) {
      if (result.LABEL === options.label) {
        break
      }
      return result
    } else if (result === CONTINUE) {
      if (result.LABEL === options.label) {
        continue
      }
      return result
    } else if (result === RETURN) {
      return result
    }
  } while (yield* evaluate(node.test, scope))
}

export function* ForStatement(node: acorn.ForStatement, scope: Scope, options: LabelOptions = {}) {
  let forScope = new Scope(scope)

  if (node.init) {
    yield* evaluate(node.init, forScope)
  }
  // Each iteration has its own `let` variables,
  // so that a closure keeps the values of the iteration it was created in
  const ownLet = node.init && node.init.type === 'VariableDeclaration' && node.init.kind === 'let'
  if (ownLet) {
    forScope = forScope.next()
  }

  for (
    ;
    node.test ? (yield* evaluate(node.test, forScope)) : true;
    ownLet && (forScope = forScope.next()),
    node.update ? yield* evaluate(node.update, forScope) : undefined
  ) {
    const subScope = new Scope(forScope)
    let result: any
    if (node.body.type === 'BlockStatement') {
      result = yield* BlockStatement(node.body, subScope, { invasived: true })
    } else {
      result = yield* evaluate(node.body, subScope)
    }

    if (result === BREAK) {
      if (result.LABEL === options.label) {
        break
      }
      return result
    } else if (result === CONTINUE) {
      if (result.LABEL === options.label) {
        continue
      }
      return result
    } else if (result === RETURN) {
      return result
    }
  }
}

export function* ForInStatement(node: acorn.ForInStatement, scope: Scope, options: LabelOptions = {}) {
  for (const value in yield* evaluate(node.right, scope)) {
    const result = yield* ForXHandler(node, scope, { value })
    if (result === BREAK) {
      if (result.LABEL === options.label) {
        break
      }
      return result
    } else if (result === CONTINUE) {
      if (result.LABEL === options.label) {
        continue
      }
      return result
    } else if (result === RETURN) {
      return result
    }
  }
}

export function* ForOfStatement(node: acorn.ForOfStatement, scope: Scope, options: LabelOptions = {}): any {
  const right = yield* evaluate(node.right, scope)
  /*<remove>*/
  if (node.await) {
    const iterator = getAsyncIterator(right)
    let ret: any
    for (
      AWAIT.RES = iterator.next(), ret = yield AWAIT;
      !ret.done;
      AWAIT.RES = iterator.next(), ret = yield AWAIT
    ) {
      const result = yield* ForXHandler(node, scope, { value: ret.value })
      if (result === BREAK) {
        if (result.LABEL === options.label) {
          break
        }
        return result
      } else if (result === CONTINUE) {
        if (result.LABEL === options.label) {
          continue
        }
        return result
      } else if (result === RETURN) {
        return result
      }
    }
  } else {
  /*</remove>*/
    for (const value of right) {
      const result = yield* ForXHandler(node, scope, { value })
      if (result === BREAK) {
        if (result.LABEL === options.label) {
          break
        }
        return result
      } else if (result === CONTINUE) {
        if (result.LABEL === options.label) {
          continue
        }
        return result
      } else if (result === RETURN) {
        return result
      }
    }
  /*<remove>*/
  }
  /*</remove>*/
}
