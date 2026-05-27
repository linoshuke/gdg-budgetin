import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { GoogleGenerativeAI } from "@google/generative-ai";

export async function POST(req: Request) {
  try {
    const geminiKey = process.env.GEMINI_API_KEY;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    // Memastikan variabel lingkungan lengkap sebelum menginisialisasi SDK
    if (!geminiKey || !supabaseUrl || !supabaseServiceKey) {
      return NextResponse.json(
        { error: "Server Configuration Error: Missing API keys in environment variables" },
        { status: 500 }
      );
    }

    // Inisialisasi dipindahkan ke dalam handler (Lazy Initialization)
    const genAI = new GoogleGenerativeAI(geminiKey);
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    const authHeader = req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized: Missing token" }, { status: 401 });
    }

    const token = authHeader.substring(7);
    const { data: { user }, error: authError } = await supabase.auth.getUser(token);

    if (authError || !user) {
      return NextResponse.json({ error: "Unauthorized: Invalid token" }, { status: 401 });
    }

    const { imageUrl } = await req.json();
    if (!imageUrl) {
      return NextResponse.json({ error: "Bad Request: imageUrl is required" }, { status: 400 });
    }

    const imageResponse = await fetch(imageUrl);
    if (!imageResponse.ok) {
      return NextResponse.json({ error: "Failed to download image from the provided URL" }, { status: 400 });
    }

    const contentType = imageResponse.headers.get("content-type") || "image/jpeg";
    const arrayBuffer = await imageResponse.arrayBuffer();
    const imageBuffer = Buffer.from(arrayBuffer);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const schemaConfig: any = {
      type: "object",
      properties: {
        merchantName: { type: "string" },
        date: { type: "string", description: "Format: YYYY-MM-DD" },
        totalAmount: { type: "number" },
        category: { type: "string", description: "Kategori transaksi" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              price: { type: "number" },
              quantity: { type: "number" },
            },
            required: ["name", "price"],
          },
        },
      },
      required: ["merchantName", "totalAmount", "category", "items"],
    };

    const model = genAI.getGenerativeModel({
      model: "gemini-2.5-flash",
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schemaConfig,
      },
    });

    const prompt = `Ekstrak detail transaksi dari gambar struk/dokumen keuangan berikut secara akurat berdasarkan skema JSON yang ditentukan.`;
    
    const geminiResult = await model.generateContent([
      prompt,
      {
        inlineData: {
          data: imageBuffer.toString("base64"),
          mimeType: contentType,
        },
      },
    ]);

    const rawResponseText = geminiResult.response.text();
    if (!rawResponseText) {
      return NextResponse.json({ error: "AI failed to extract data from the receipt" }, { status: 500 });
    }

    const extractedData = JSON.parse(rawResponseText);

    const { data: transaction, error: dbError } = await supabase
      .from("transactions")
      .insert({
        user_id: user.id,
        merchant: extractedData.merchantName,
        amount: extractedData.totalAmount,
        category: extractedData.category,
        date: extractedData.date || new Date().toISOString().split("T")[0],
        items: extractedData.items,
        image_url: imageUrl,
      })
      .select()
      .single();

    if (dbError) {
      return NextResponse.json({ error: `Database error: ${dbError.message}` }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      message: "Receipt successfully extracted and saved",
      data: transaction,
    });

  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Internal Server Error";
    console.error("Extractor Error:", error);
    return NextResponse.json(
      { error: errorMessage },
      { status: 500 }
    );
  }
}