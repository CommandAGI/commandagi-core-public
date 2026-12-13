// Formula AST node types (shared by parser + evaluator).

export type Node =
  | { type: "num"; value: number }
  | { type: "str"; value: string }
  | { type: "bool"; value: boolean }
  | { type: "ref"; ref: string } // resolved A1, possibly sheet-qualified
  | { type: "range"; range: string } // A1:B3, possibly sheet-qualified
  | { type: "unary"; op: string; operand: Node }
  | { type: "binary"; op: string; left: Node; right: Node }
  | { type: "call"; name: string; args: Node[] }
  | { type: "name"; name: string }; // a bare identifier (named constant or #NAME?)
