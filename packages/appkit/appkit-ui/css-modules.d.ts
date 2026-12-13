// Ambient declaration for CSS Modules — lets `import styles from "./x.module.css"` typecheck (the class
// map is resolved by the bundler at build time; tsc only needs the shape). Picked up via the tsconfig
// `**/*.ts` include. Without this, any `*.module.css` import (e.g. LoadingSquare) fails TS2307.
declare module "*.module.css" {
  const classes: { readonly [key: string]: string };
  export default classes;
}
