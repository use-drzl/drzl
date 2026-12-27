# ---------------------------------------------------------------------------------------------
# The effect and fast-check output under effect 4 and fast-check 5, from the packed artefacts.
#
# The consumer above holds effect 3 and fast-check 4, because the effect-http generator's
# @effect/platform still requires effect 3 and scripts/verify/peer-pins.sh holds each consumer peer
# to one major. The effect and fast-check generators also write for effect 4 and fast-check 5, and
# each package's unit suite runs against both majors, but from source. This asks the same question
# of what a consumer installs.
#
# Two empty projects take the same tarballs and the same three parity schemas, one with the older
# majors and one with the newer, and each generates. Nothing tells the effect generator which major
# to write for: it reads the install, so the two trees exercising two majors is itself the test of
# that. The newer tree has to typecheck under every module resolution, every pool value through
# every column of every effect schema has to get the same answer in both trees, decoded value
# included, bar the differences harness/effect-majors-compare.mjs names, and every emitted
# arbitrary has to draw.
# ---------------------------------------------------------------------------------------------
echo "==> the effect and fast-check output under effect 4 and fast-check 5"
NEXT="$WORK/next-majors"
for major in 3 4; do
  tree="$NEXT/effect-$major"
  mkdir -p "$tree/src"
  if [ "$major" = 3 ]; then
    effect_spec="$EFFECT_SPEC"
    fast_check_spec="$FAST_CHECK_SPEC"
  else
    effect_spec="$EFFECT_NEXT_SPEC"
    fast_check_spec="$FAST_CHECK_NEXT_SPEC"
  fi
  (
    cd "$tree"
    echo '{ "name": "next-majors", "private": true, "type": "module" }' > package.json
    # `--legacy-peer-deps`, because only two generators run here and npm would otherwise install
    # every other generator's required peers at whatever `latest` serves. valibot, arktype and
    # TypeBox are named because the probe pool module imports them.
    npm install --no-audit --no-fund --loglevel=error --legacy-peer-deps \
      "$TARS"/*.tgz drizzle-orm@"$DRIZZLE_V1" "$effect_spec" "$fast_check_spec" \
      valibot "$ARKTYPE_SPEC" @sinclair/typebox tsx typescript >/dev/null
    echo "    effect $(installed effect), fast-check $(installed fast-check)"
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
  ],
});
CONFIG
      npx drzl generate --config "drzl.$dialect.config.ts" >/dev/null
    done
    # applyDefaults, once, because it is the one option whose effect 4 spelling reaches for a
    # second module.
    cat > drzl.pg-defaults.config.ts <<CONFIG
import { defineConfig } from '@drzl/cli/config';

export default defineConfig({
  schema: 'src/schema-pg.ts',
  outDir: 'src/gen/pg-defaults',
  generators: [{ kind: 'effect', path: 'src/gen/pg-defaults/effect', applyDefaults: true }],
});
CONFIG
    npx drzl generate --config drzl.pg-defaults.config.ts >/dev/null
    cp "$HARNESS/parity-pool.ts" src/pool.ts
    cp "$HARNESS/effect-majors.ts" src/effect-majors.ts
  )
done

# Each tree wrote for its own major. Checked on the text, because the differential below compares
# behaviour, and two trees that both wrote effect 3 code would compare equal.
if ! grep -q 'toStandardSchemaV1' "$NEXT/effect-4/src/gen/pg/effect/matrix.effect.ts"; then
  echo "FAIL: the effect generator wrote effect 3 code into a project that installed effect 4." >&2
  exit 1
fi
if grep -q 'toStandardSchemaV1' "$NEXT/effect-3/src/gen/pg/effect/matrix.effect.ts"; then
  echo "FAIL: the effect generator wrote effect 4 code into a project that installed effect 3." >&2
  exit 1
fi
if ! grep -q "import \* as Effect from 'effect/Effect'" "$NEXT/effect-4/src/gen/pg-defaults/effect/defaulted.effect.ts"; then
  echo "FAIL: the effect 4 output with applyDefaults does not import Effect for its defaults." >&2
  exit 1
fi

(
  cd "$NEXT/effect-4"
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
      echo "FAIL: the effect 4 and fast-check 5 output does not typecheck under moduleResolution=$mr" >&2
      exit 1
    fi
  done
  echo "    effect 4 and fast-check 5 output typechecks under bundler, node16 and nodenext"
)

for major in 3 4; do
  if ! (cd "$NEXT/effect-$major" && npx tsx src/effect-majors.ts > "$NEXT/answers-$major.json"); then
    echo "FAIL: the effect $major tree could not answer the pool. Its own output above says why." >&2
    exit 1
  fi
done
node "$HARNESS/effect-majors-compare.mjs" "$NEXT/answers-3.json" "$NEXT/answers-4.json" || exit 1

cp "$HARNESS/fast-check-draws.ts" "$NEXT/effect-4/src/fast-check-draws.ts"
(cd "$NEXT/effect-4" && npx tsx src/fast-check-draws.ts) || exit 1
