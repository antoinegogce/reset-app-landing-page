import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { Resend } from "resend";
import prisma from "@/lib/db";
import { rateLimiter, visitorKey } from "@/lib/rate-limit";
import { waitlistConfirmationEmail } from "@/lib/emails/waitlist-confirmation";

function isValidEmail(input: unknown): input is string {
  if (typeof input !== "string") return false;
  const email = input.trim();
  if (email.length < 3 || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

// Par visiteur : 5 requêtes par minute et 20 par heure.
const perMinute = rateLimiter(5, 60_000);
const perHour = rateLimiter(20, 60 * 60_000);
// Pour tout le site : au-delà, l'inscription est gardée mais l'email de confirmation n'est pas envoyé.
const confirmationEmails = rateLimiter(50, 60 * 60_000);

export async function POST(req: Request) {
  try {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      console.error("Waitlist error: RESEND_API_KEY is not configured");
      return NextResponse.json(
        { ok: false, error: "Impossible d'enregistrer l'email." },
        { status: 500 },
      );
    }

    const visitor = visitorKey(req.headers.get("x-forwarded-for"));

    if (!perMinute(visitor) || !perHour(visitor)) {
      return NextResponse.json(
        { ok: false, error: "Trop de requêtes. Réessaie plus tard." },
        { status: 429 },
      );
    }

    const body = (await req.json()) as { email?: unknown; website?: unknown };

    if (body.website && typeof body.website === "string" && body.website.length > 0) {
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (!isValidEmail(body.email)) {
      return NextResponse.json(
        { ok: false, error: "Email invalide." },
        { status: 400 },
      );
    }

    const email = normalizeEmail(body.email);
    const resend = new Resend(apiKey);

    let entry: { id: string };

    try {
      entry = await prisma.waitlistEntry.create({
        data: { email },
        select: { id: true },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError
        && err.code === "P2002"
      ) {
        return NextResponse.json({ ok: true }, { status: 200 });
      }
      throw err;
    }

    const { error: contactError } = await resend.contacts.create({ email });

    if (
      contactError
      && !contactError.message?.includes("already exists")
    ) {
      console.error("Resend contact error:", contactError);
    }

    const fromEmail = process.env.RESEND_FROM_EMAIL;
    if (!fromEmail) {
      console.warn("Waitlist warning: RESEND_FROM_EMAIL is not configured, skipping confirmation email");
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (!confirmationEmails("all")) {
      console.warn("Waitlist warning: confirmation email limit reached, skipping confirmation email");
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    const { subject, text, html } = waitlistConfirmationEmail();
    const { error: emailError } = await resend.emails.send({
      from: fromEmail,
      to: email,
      replyTo: process.env.RESEND_REPLY_TO ?? "appreset@proton.me",
      subject,
      text,
      html,
      headers: {
        "List-Unsubscribe": `<mailto:${process.env.RESEND_REPLY_TO ?? "appreset@proton.me"}?subject=unsubscribe>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });

    if (emailError) {
      console.error("Resend email error:", emailError);
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    await prisma.waitlistEntry.update({
      where: { id: entry.id },
      data: { confirmationSentAt: new Date() },
    });

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (err) {
    console.error("Waitlist error:", err);
    return NextResponse.json(
      { ok: false, error: "Requête invalide." },
      { status: 400 },
    );
  }
}