declare module "three/examples/jsm/loaders/usd/USDAParser.js" {
  export class USDAParser {
    parseData(text: string): { specsByPath: Record<string, { fields?: Record<string, unknown> }> };
  }
}

declare module "three/examples/jsm/loaders/usd/USDCParser.js" {
  export class USDCParser {
    parseData(buffer: ArrayBuffer): {
      specsByPath: Record<string, { fields?: Record<string, unknown> }>;
    };
  }
}

declare module "three/examples/jsm/loaders/usd/USDComposer.js" {
  import type { Group, LoadingManager } from "three";

  export class USDComposer {
    constructor(manager?: LoadingManager | null);
    compose(
      parsedData: { specsByPath: Record<string, { fields?: Record<string, unknown> }> },
      assets?: Record<string, unknown>,
      variantSelections?: Record<string, string>,
      basePath?: string,
    ): Group;
  }
}
