import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "INKBRIDGE — Pre-hack Prototype",
  description: "Test frame-accurate transitions between live-action and ink-styled video.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
