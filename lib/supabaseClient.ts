import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Client Supabase créé « à la demande » : rien ne s'exécute à l'import.
// Avant, createClient() était appelé dès l'import avec une URL vide si les variables
// n'étaient pas disponibles pendant `next build` (build Docker / Koyeb) -> « supabaseUrl is required »
// et le build entier échouait sur /admin.
let client: SupabaseClient | null = null;

function resolveClient(): SupabaseClient {
  if (client) {
    return client;
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Supabase non configuré : NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY manquantes " +
        "(à définir comme variables de BUILD, elles sont intégrées au bundle navigateur)."
    );
  }

  client = createClient(supabaseUrl, supabaseAnonKey);
  return client;
}

// `supabase` garde exactement la même utilisation qu'avant (supabase.from(...), supabase.auth...),
// mais le vrai client n'est construit qu'au premier appel.
export const supabase = new Proxy({} as SupabaseClient, {
  get(_target, property) {
    const instance = resolveClient();
    const value = Reflect.get(instance, property, instance);
    return typeof value === "function" ? value.bind(instance) : value;
  },
});

export const getSupabaseClient = () => resolveClient();
