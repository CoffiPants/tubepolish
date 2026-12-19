import type { Metadata, Viewport } from "next";
import { Roboto } from "next/font/google";
import "./globals.css";

// The app chrome uses the system UI font, close to SF Pro on Apple devices.
// Roboto stays loaded only for the YouTube previews, which imitate YouTube.
const roboto = Roboto({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-roboto",
});

export const metadata: Metadata = {
  title: "TubePolish - YouTube Thumbnail Preview",
  description: "Preview your YouTube thumbnail in different layouts",
};

export const viewport: Viewport = {
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={roboto.variable}>
      <body>{children}</body>
    </html>
  );
}
