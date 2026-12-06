import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const entry = process.argv[2].startsWith("https://") ? process.argv[2] : resolve(process.argv[2]);
const fixtures = resolve(process.argv[3]);
const current = resolve(fixtures, "current.json");
const previous = resolve(fixtures, "previous.json");
const model = "synthetic-product-demo";

async function checkClient(currentPath, previousPath, test) {
    const transport = new StdioClientTransport({
        command: "npx",
        args: ["-y", "--package", entry, "--", "giky-fleur-catalog-review"],
        env: { GIKY_REVIEW_CURRENT: currentPath, GIKY_REVIEW_PREVIOUS: previousPath, npm_config_cache: process.env.npm_config_cache },
        stderr: "pipe"
    });
    const client = new Client({ name: "giky-synthetic-test", version: "0.1.0" });
    transport.stderr?.on("data", (chunk) => process.stderr.write(chunk));
    try {
        await client.connect(transport);
        await test(client);
    } finally {
        await client.close();
    }
}
function data(result) {
    assert.equal(result.isError, undefined);
    return JSON.parse(result.content[0].text);
}
await checkClient(current, previous, async (client) => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(({ name }) => name).sort(), ["compare_catalog_model", "inspect_catalog_model"]);
    assert(tools.every((tool) => tool.annotations.readOnlyHint && tool.annotations.openWorldHint === false));
    const inspect = data(await client.callTool({ name: "inspect_catalog_model", arguments: { model, limit: 1 } }));
    assert.equal(inspect.rows[0].amount, "0.280000");
    assert.deepEqual(inspect.rows[0].when, { audio: false, quality: "standard" });
    assert.equal(inspect.rows[0].inputImageFee.amount, "0.012000");
    assert.equal(inspect.generationAvailable, false);
    assert(!JSON.stringify(inspect).includes("Synthetic sample only"));
    const image = data(await client.callTool({ name: "inspect_catalog_model", arguments: { model: "synthetic-listing-image" } }));
    assert.equal(image.rows[0].resolution, "1024*1536");
    const compare = data(await client.callTool({ name: "compare_catalog_model", arguments: { model } }));
    assert.equal(compare.rows.length, 1);
    assert.equal(compare.rows[0].previous.amount, "0.250000");
    assert.equal(compare.rows[0].current.amount, "0.280000");
    assert.equal(compare.rows[0].type, "changed");
    const bad = await client.callTool({ name: "inspect_catalog_model", arguments: { model: "unknown-model" } });
    assert(bad.isError);
    const empty = data(await client.callTool({ name: "inspect_catalog_model", arguments: { model, offset: 1 } }));
    assert.equal(empty.rows.length, 0);
    assert.equal(empty.totalRows, 1);
});
const currencyMismatch = resolve(fixtures, "currency-mismatch.json");
const dataIn = JSON.parse(await readFile(previous, "utf8"));
await writeFile(currencyMismatch, JSON.stringify({ ...dataIn, currency: "EUR" }));
await checkClient(current, currencyMismatch, async (client) => {
    const response = await client.callTool({ name: "compare_catalog_model", arguments: { model } });
    assert(response.isError);
    assert.match(response.content[0].text, /different currencies/);
});
const oversized = resolve(fixtures, "oversized.json");
await writeFile(oversized, " ".repeat(2097153));
await checkClient(oversized, previous, async (client) => {
    const response = await client.callTool({ name: "inspect_catalog_model", arguments: { model } });
    assert(response.isError);
    assert.match(response.content[0].text, /2 MiB/);
});
console.log("Exact published Fleur archive verified on Node 20.9.0: tools, pricing, fees, redaction, changes, pagination, unknown model, currency and byte limit");
