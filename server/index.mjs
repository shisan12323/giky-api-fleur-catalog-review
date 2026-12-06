#!/usr/bin/env node
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const slugFormat = /^[a-z0-9][a-z0-9._-]{0,100}$/i;
const tokenFormat = /^[a-z0-9][a-z0-9._/-]{0,95}$/i;
const priceFormat = /^\d{1,9}(?:\.\d{1,12})?$/;
const maxBytes = 2 * 1024 * 1024;
const statuses = ["image", "video", "audio", "other"];
const scalar = z.union([z.string().regex(tokenFormat), z.number().finite(), z.boolean()]);
const safeRow = z.object({
    amount: z.string().regex(priceFormat),
    unit: z.string().regex(tokenFormat),
    resolution: z.string().regex(/^[a-z0-9][a-z0-9.*_-]{0,31}$/i).nullable().optional(),
    duration: z.number().min(0).max(1200).nullable().optional(),
    operation: z.string().regex(tokenFormat),
    when: z.record(z.string().regex(tokenFormat), scalar).nullable().optional(),
    inputImageFee: z.object({ amount: z.string().regex(priceFormat), free: z.number().int().min(0).max(100) }).nullable().optional(),
    revision: z.number().int().min(0).optional()
});
const catalogShape = z.object({
    currency: z.string().regex(/^[A-Z]{3}$/),
    models: z.array(z.object({
        slug: z.string().regex(slugFormat),
        kind: z.string().regex(tokenFormat),
        generationAvailable: z.boolean().optional(),
        prices: z.array(z.unknown()).max(512)
    })).max(512)
});
const input = {
    model: z.string().regex(slugFormat),
    offset: z.number().int().min(0).max(1024).default(0),
    limit: z.number().int().min(1).max(30).default(15)
};

async function readSnapshot(path) {
    if (!path || !isAbsolute(path)) {
        throw new Error("Select an absolute local catalog file in the extension settings.");
    }
    let file;
    try {
        file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
        if (!(await file.stat()).isFile()) {
            throw new Error("A snapshot must be a regular file.");
        }
        const buffer = Buffer.alloc(maxBytes + 1);
        let used = 0;
        while (used < buffer.length) {
            const { bytesRead } = await file.read(buffer, used, buffer.length - used, null);
            if (!bytesRead) break;
            used += bytesRead;
        }
        if (used > maxBytes) {
            throw new Error("A snapshot must be smaller than 2 MiB.");
        }
        const parsed = catalogShape.safeParse(JSON.parse(buffer.toString("utf8", 0, used)));
        if (!parsed.success) {
            throw new Error("Expected a Giky catalog JSON with currency and models.");
        }
        return parsed.data;
    } catch {
        throw new Error("Could not read the selected Giky catalog JSON. Check its format and the 2 MiB limit.");
    } finally {
        await file?.close();
    }
}

function modelRows(snapshot, slug) {
    const found = snapshot.models.filter((item) => item.slug === slug);
    if (found.length !== 1) {
        throw new Error("The selected snapshot must contain exactly one model with this slug.");
    }
    const model = found[0];
    const prices = model.prices.map((entry) => {
        const result = safeRow.safeParse(entry);
        if (!result.success) {
            throw new Error("This model contains an unsupported pricing option.");
        }
        const row = result.data;
        return {
            operation: row.operation,
            unit: row.unit,
            resolution: row.resolution ?? null,
            duration: row.duration ?? null,
            when: Object.fromEntries(Object.entries(row.when ?? {}).sort(([left], [right]) => left.localeCompare(right))),
            amount: row.amount,
            inputImageFee: row.inputImageFee ?? null,
            revision: row.revision ?? null
        };
    });
    return { model: slug, kind: statuses.includes(model.kind) ? model.kind : "other",
             generationAvailable: model.generationAvailable ?? null, prices };
}

function byConditions(prices) {
    const result = new Map();
    for (const row of prices) {
        const key = JSON.stringify([row.operation, row.unit, row.resolution, row.duration, row.when]);
        if (result.has(key)) {
            throw new Error("Multiple pricing rows share the same conditions. Review the snapshot directly.");
        }
        result.set(key, row);
    }
    return result;
}

function listChanges(previous, current) {
    const before = byConditions(previous);
    const after = byConditions(current);
    return [...new Set([...before.keys(), ...after.keys()])].sort().flatMap((key) => {
        const oldPrice = before.get(key) ?? null;
        const newPrice = after.get(key) ?? null;
        if (JSON.stringify(oldPrice) === JSON.stringify(newPrice)) return [];
        return [{ type: oldPrice === null ? "added" : newPrice === null ? "removed" : "changed", previous: oldPrice, current: newPrice }];
    });
}

function page(rows, offset, limit) {
    return { totalRows: rows.length, offset, limit, rows: rows.slice(offset, offset + limit) };
}

function success(data) {
    return { content: [{ type: "text", text: JSON.stringify({ source: "local_catalog_snapshot", ...data }) }] };
}
function problem(error) {
    return { isError: true, content: [{ type: "text", text: error.message }] };
}

const server = new McpServer({ name: "giky-catalog-review", version: "0.1.0" });
const annotations = { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false };
server.registerTool("inspect_catalog_model", {
    description: "Inspect a model's saved price rows, fee fields, and conditions without contacting Giky API.",
    inputSchema: input,
    annotations
}, async ({ model, offset, limit }) => {
    try {
        const snapshot = await readSnapshot(process.env.GIKY_REVIEW_CURRENT);
        const { prices, ...detail } = modelRows(snapshot, model);
        return success({ currency: snapshot.currency, ...detail, ...page(prices, offset, limit) });
    } catch (error) {
        return problem(error);
    }
});
server.registerTool("compare_catalog_model", {
    description: "Compare the same model in two locally saved catalogs. Shows additions, removals, amounts, and condition changes.",
    inputSchema: input,
    annotations
}, async ({ model, offset, limit }) => {
    try {
        const [previous, current] = await Promise.all([
            readSnapshot(process.env.GIKY_REVIEW_PREVIOUS),
            readSnapshot(process.env.GIKY_REVIEW_CURRENT)
        ]);
        if (previous.currency !== current.currency) {
            return problem(new Error("Snapshots use different currencies and cannot be compared directly."));
        }
        return success({ model, currency: current.currency,
            ...page(listChanges(modelRows(previous, model).prices, modelRows(current, model).prices), offset, limit) });
    } catch (error) {
        return problem(error);
    }
});

await server.connect(new StdioServerTransport());
