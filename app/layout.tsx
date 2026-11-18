import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Live Meeting Copilot",
  description:
    "Real-time speaker-labelled meeting transcript with OpenCode suggestions derived from a loaded brief.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
