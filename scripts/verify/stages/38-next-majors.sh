# ---------------------------------------------------------------------------------------------
# The effect, fast-check and arktype output under the newest majors, from the packed artefacts.
#
# The consumer above holds effect 3, fast-check 4 and arktype 2: the effect-http generator's
# @effect/platform still requires effect 3, and scripts/verify/peer-pins.sh holds each consumer peer
# to one major. The effect, fast-check and arktype generators also write for effect 4, fast-check 5
# and arktype 3, and each package's unit suite runs against both majors, but from source. This asks
# the same question of what a consumer installs.
#
# Two empty projects take the same tarballs and the same three parity schemas, one with the older
# majors and one with the newer, and each generates. Nothing tells the effect generator which major
# to write for: it reads the install, so the two trees exercising two majors is itself the test of
# that. The arktype generator writes one text for both majors. The newer tree has to typecheck under
# every module resolution, every pool value through every column of every effect and arktype schema
# has to get the same answer in both trees, decoded value included, bar the differences
# harness/majors-compare.mjs names, and every emitted arbitrary has to draw.
# ---------------------------------------------------------------------------------------------
echo "==> the effect, fast-check and arktype output under effect 4, fast-check 5 and arktype 3"
NEXT="$WORK/next-majors"
for tree in older newer; do
  mkdir -p "$NEXT/$tree/src"
  if [ "$tree" = older ]; then
    specs=("$EFFECT_SPEC" "$FAST_CHECK_SPEC" "$ARKTYPE_SPEC")
  else
    specs=("$EFFECT_NEXT_SPEC" "$FAST_CHECK_NEXT_SPEC" "$ARKTYPE_NEXT_SPEC")
  fi
  (
    cd "$NEXT/$tree"
    echo '{ "name": "next-majors", "private": true, "type": "module" }' > package.json
    # `--legacy-peer-deps`, because only three generators run here and npm would otherwise install
    # every other generator's required peers at whatever `latest` serves. valibot and TypeBox are
    # named because the probe pool module imports them, as it does arktype.
    npm install --no-audit --no-fund --loglevel=error --legacy-peer-deps \
      "$TARS"/*.tgz drizzle-orm@"$DRIZZLE_V1" "${specs[@]}" \
      valibot @sinclair/typebox tsx typescript >/dev/null
    echo "    $tree: effect $(installed effect), fast-check $(installed fast-check), arktype $(installed arktype)"
    for dialect in pg mysql sqlite; do
      cp "$FIXTURES/parity-$dialect.schema.ts" "src/schema-$dialect.ts"
      cat > "drzl.$dialect.config.ts" <<CONFIG
import { defineConfig } from '@drzl/cli/config';

export default defineConfig({
  schema: 'src/schema-$dialect.ts',
  outDir: 'src/gen/$dialect',
  generators: [
    { kind: 'effect', path: 'src/gen/$dialect/effect' },
    { kind: 'fast-check', path: 'src/gen/$dialect/fast-check' },
    { kind: 'arktype', path: 'src/gen/$dialect/arktype' },
  ],
});
CONFIG
      npx drzl generate --config "drzl.$dialect.config.ts" >/dev/null
    done
    # applyDefaults, once, because it is the one option whose effect 4 spelling reaches for a
    # second module, and the one that puts a narrow beside a default in arktype.
    cat > drzl.pg-defaults.config.ts <<CONFIG
import { defineConfig } from '@drzl/cli/config';

export default defineConfig({
  schema: 'src/schema-pg.ts',
  outDir: 'src/gen/pg-defaults',
  generators: [
    { kind: 'effect', path: 'src/gen/pg-defaults/effect', applyDefaults: true },
    { kind: 'arktype', path: 'src/gen/pg-defaults/arktype', applyDefaults: true },
  ],
});
CONFIG
    npx drzl generate --config drzl.pg-defaults.config.ts >/dev/null
    cp "$HARNESS/parity-pool.ts" src/pool.ts
    cp "$HARNESS/effect-majors.ts" src/effect-majors.ts
    cp "$HARNESS/arktype-majors.ts" src/arktype-majors.ts
  )
done

# Each tree wrote for its own effect major. Checked on the text, because the differential below
# compares behaviour, and two trees that both wrote effect 3 code would compare equal. Fixed
# strings, and either quote, since the output is formatted only where a formatter is installed.
if ! grep -q -F 'toStandardSchemaV1' "$NEXT/newer/src/gen/pg/effect/matrix.effect.ts"; then
  echo "FAIL: the effect generator wrote effect 3 code into a project that installed effect 4." >&2
  exit 1
fi
if grep -q -F 'toStandardSchemaV1' "$NEXT/older/src/gen/pg/effect/matrix.effect.ts"; then
  echo "FAIL: the effect generator wrote effect 4 code into a project that installed effect 3." >&2
  exit 1
fi
if ! grep -q -F -e "from 'effect/Effect'" -e 'from "effect/Effect"' "$NEXT/newer/src/gen/pg-defaults/effect/defaulted.effect.ts"; then
  echo "FAIL: the effect 4 output with applyDefaults does not import Effect for its defaults." >&2
  exit 1
fi

(
  cd "$NEXT/newer"
  for mr in bundler node16 nodenext; do
    mod="$mr"
    [ "$mr" = "bundler" ] && mod="esnext"
    cat > tsconfig.probe.json <<EOF
{
  "compilerOptions": {
    "strict": true, "noEmit": true, "target": "es2022", "lib": ["es2023", "dom"],
    "module": "$mod", "moduleResolution": "$mr", "skipLibCheck": true
  },
  "include": ["src/gen/**/*.ts", "src/schema-*.ts"]
}
EOF
    if ! npx tsc -p tsconfig.probe.json; then
      echo "FAIL: the output under the newer majors does not typecheck under moduleResolution=$mr" >&2
      exit 1
    fi
  done
  echo "    effect 4, fast-check 5 and arktype 3 output typechecks under bundler, node16 and nodenext"
)

for library in effect arktype; do
  for tree in older newer; do
    if ! (cd "$NEXT/$tree" && npx tsx "src/$library-majors.ts" > "$NEXT/$library-$tree.json"); then
      echo "FAIL: the $tree tree could not answer the pool for $library. Its own output above says why." >&2
      exit 1
    fi
  done
  node "$HARNESS/majors-compare.mjs" "$library" "$NEXT/$library-older.json" "$NEXT/$library-newer.json" || exit 1
done

cp "$HARNESS/fast-check-draws.ts" "$NEXT/newer/src/fast-check-draws.ts"
(cd "$NEXT/newer" && npx tsx src/fast-check-draws.ts) || exit 1
