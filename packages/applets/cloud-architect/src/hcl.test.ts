import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseProject } from "./hcl";
import { SAMPLE_PROJECT } from "./sample";
import { formatResourceRef } from "./model";

describe("hcl.ts parses a Terraform project into the deployable-system schema", () => {
  it("recovers every resource, its stable identity, and its dependency relations", () => {
    const system = parseProject(SAMPLE_PROJECT);

    // 11 resource blocks across the sample stack's five files (main.tf holds only meta blocks).
    assert.equal(system.resources.length, 11);
    assert.equal(system.environments.length, 0);

    const vpc = system.resources.find((r) => r.ref.id === "aws_vpc.main");
    assert.ok(vpc, "aws_vpc.main must be recovered");
    assert.equal(vpc!.ref.kind, "aws_vpc");
    assert.equal(vpc!.label, "main");
    assert.equal(formatResourceRef(vpc!.ref), "res:aws_vpc:aws_vpc.main");
    assert.equal(vpc!.origin.source, "terraform");
    if (vpc!.origin.source === "terraform") assert.equal(vpc!.origin.blockKind, "resource");

    // aws_subnet.public references aws_vpc.main.id → a depends_on relation.
    const subnetToVpc = system.relations.find(
      (r) => r.from.id === "aws_subnet.public" && r.to.id === "aws_vpc.main",
    );
    assert.ok(subnetToVpc, "the subnet must depend on the vpc it references");
    assert.equal(subnetToVpc!.kind, "depends_on");

    // The cross-provider edge: the Cloudflare DNS record references the AWS CloudFront distribution.
    const crossCloud = system.relations.find(
      (r) => r.from.id === "cloudflare_record.www" && r.to.id === "aws_cloudfront_distribution.cdn",
    );
    assert.ok(crossCloud, "a multi-provider reference must still become a relation");

    const info = system.diagnostics.find((d) => d.code === "parsed");
    assert.ok(info);
    assert.equal(info!.args?.resources, 11);
  });

  it("reports, rather than silently drops, an empty project", () => {
    const system = parseProject([{ path: "empty.tf", text: "# nothing here\n" }]);
    assert.equal(system.resources.length, 0);
    assert.ok(system.diagnostics.some((d) => d.code === "noResources"));
  });
});
