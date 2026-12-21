// «Mándame fotos» con dos o más modelos: un carrusel, no fotos sueltas; si no se puede, las fotos de siempre.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const a = readFileSync(new URL('../supabase/functions/_shared/atajo.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('el atajo manda carrusel con 2 o más modelos y cae a fotos sueltas si no se pudo', () => {
  assert.match(a, /import \{ enviarCarrusel \} from "\.\/carrusel\.ts"/);
  const iCarrusel = a.indexOf('if (elegidos.length >= 2 && ctx.config.usar_botones)');
  const iFotos = a.indexOf('let enviadas = 0;');
  assert.ok(iCarrusel > 0 && iFotos > iCarrusel, 'el carrusel se intenta antes que las fotos una por una');
  assert.match(a, /if \(idCarrusel !== null\) \{[\s\S]*?return true;/);
  // con un solo modelo no hay carrusel: la condición pide dos
  assert.match(a, /elegidos\.length >= 2/);
  // el estado queda «eligiendo» con los mismos modelos, como tras las fotos
  assert.match(a, /fase: "eligiendo",\s*modelos: modelos\.length \? modelos : elegidos/);
});
