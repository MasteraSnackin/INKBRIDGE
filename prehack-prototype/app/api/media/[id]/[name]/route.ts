import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { jobFile, readJob } from "@/lib/job-store";
import { isLoopbackRequest, safeError } from "@/lib/security";
import { parseByteRange } from "@/lib/byte-range";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; name: string }> },
) {
  if (!isLoopbackRequest(request)) {
    return Response.json({ error: "Local request rejected" }, { status: 403 });
  }
  try {
    const { id, name } = await params;
    const job = await readJob(id);
    const media = [job.source, job.reference, job.styled, job.render].find(
      (candidate) => candidate?.fileName === name,
    );
    if (!media) throw new Error("Media not found");
    const filePath = jobFile(id, media.fileName);
    const fileStats = await stat(filePath);
    const range = request.headers.get("range");

    if (range) {
      const parsedRange = parseByteRange(range, fileStats.size);
      if (!parsedRange) {
        return new Response(null, {
          status: 416,
          headers: {
            "Content-Range": `bytes */${fileStats.size}`,
            "Accept-Ranges": "bytes",
          },
        });
      }
      const { start, end } = parsedRange;
      const stream = createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream) as ReadableStream, {
        status: 206,
        headers: {
          "Content-Type": media.mimeType,
          "Content-Length": String(end - start + 1),
          "Content-Range": `bytes ${start}-${end}/${fileStats.size}`,
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        },
      });
    }

    const stream = createReadStream(filePath);
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      headers: {
        "Content-Type": media.mimeType,
        "Content-Length": String(fileStats.size),
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return Response.json({ error: safeError(error) }, { status: 404 });
  }
}
