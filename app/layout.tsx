import type { ReactNode } from "react";

// L'admin dépend de la session et de Supabase : jamais pré-rendu pendant `next build`.
export const dynamic = "force-dynamic";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return children;
}
