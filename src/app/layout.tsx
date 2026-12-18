import type { Metadata } from "next"
import "./globals.css"
import { Header } from "@/components/Header"

export const metadata: Metadata = {
  title: "Systema Constructum",
  description: "A taxonomic guide to human construction",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>
        <Header />
        <main>
          {children}
        </main>
      </body>
    </html>
  )
}
