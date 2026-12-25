# Cursia — Identidad visual «Zafiro & Hielo»

Identidad propia de Cursia, independiente de cualquier institución. Diseño móvil minimalista, limpio y moderno: sin sombras pesadas ni ruido visual.

## Paleta (variables CSS en `:root` de `styles.css`)

| Variable | Valor | Uso |
|---|---|---|
| `--brand-navy` / `--brand-primary` | `#1E40AF` | Zafiro: color principal, header, acento primario y tarjeta hero |
| `--brand-cyan` / `--brand-accent` | `#3B82F6` | Azul brillante: acento secundario puntual (progreso, detalles) |
| `--brand-blue` | `#0284C7` | Azul medio: estados activos secundarios y bloques de código |
| `--brand-gold` / `--badge-bg` | `#DBEAFE` | Hielo azulado: uso exclusivo para micro-badges (semestre/avisos), con texto `--badge-text: #1E3A8A` |
| `--bg-app` | `#F6F8FB` | Fondo principal claro |
| `--bg-card` | `#FFFFFF` | Fondo de tarjetas (con borde `1px solid #E2E8F0`) |
| `--text-main` | `#0F172A` | Texto principal |
| `--text-muted` | `#64748B` | Texto secundario |

Alias adicionales: `--badge-text: #1E3A8A`, `--border: #E2E8F0`, `--accent: var(--brand-primary)`.

## Reglas de aplicación
- Acento principal = `--brand-primary` (`#1E40AF`) en botones primarios, encabezado y hero; `--brand-accent` (`#3B82F6`) solo en detalles puntuales como el trazo de progreso.
- Tarjetas: fondo blanco (`--bg-card`) + borde fino `1px solid #E2E8F0`; sin sombras difusas grandes.
- Micro-badges/avisos: fondo `--badge-bg` (`#DBEAFE`) con texto `--badge-text` (`#1E3A8A`).
- Dock inferior: estilo claro en modo claro (fondo superficie, borde superior `1px solid #E2E8F0`); en modo oscuro adapta al tema con `--bg-surface` y borde `--border-soft` sutil, texto claro. Íconos con etiqueta; color de acento solo en la pestaña activa, **sin recuadro/borde/fondo** alrededor del activo.
- Píldoras de días: sólidas, sin halo recortado.
- Sin afiliación institucional en la interfaz: el encabezado muestra solo el saludo; en «Acerca de» se indica que es una app independiente.
- Preservar responsive, safe-areas (`env(safe-area-inset-*)`) y lógica JS. No tocar `js/storage.js` ni `js/db.js`.
