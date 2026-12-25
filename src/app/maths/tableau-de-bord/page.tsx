import Link from "next/link";
import { loadGraph } from "@/lib/maths/graph/load";
import { chargerDonnees, minutesByNode } from "@/server/maths/data";
import { evidenceParNoeud } from "@/lib/maths/progression/evidence";
import { computeStates } from "@/lib/maths/progression/rules";
import {
  chargeAVenir,
  courbeOubli,
  heuresParDomaine,
  noeudsFragiles,
  reussiteParTag,
  type EtatCarteBrut,
} from "@/lib/maths/stats";
import {
  BarresHeures,
  BarresReussite,
  CourbeRetention,
  HistogrammeCharge,
} from "@/components/maths/graphiques";
import { ETAT, marqueur, minutes as fmtMinutes } from "@/lib/maths/etat";
import { Info } from "@/components/ui/Info";

export default async function TableauDeBord() {
  const maintenant = new Date();
  const graph = loadGraph();
  const donnees = await chargerDonnees();
  const preuves = evidenceParNoeud(graph, donnees);
  const etats = computeStates(graph, preuves);

  const cartes: EtatCarteBrut[] = [...donnees.reviewStates.values()].map((r) => ({
    nodeId: r.nodeId,
    stability: r.stability,
    due: r.due,
    lastReview: r.lastReview,
    lapses: r.lapses,
  }));
  const tentatives = donnees.attempts;

  const domaines = heuresParDomaine(graph, etats, minutesByNode(donnees));
  const tags = reussiteParTag(
    graph,
    tentatives.map((t) => ({
      nodeId: t.nodeId,
      difficulty: t.difficulty,
      outcome: t.outcome,
      minutesSpent: t.minutesSpent,
    })),
  );
  const oubli = courbeOubli(cartes, maintenant, 60);
  const charge = chargeAVenir(cartes, maintenant, 30);
  const fragiles = noeudsFragiles(graph, etats, preuves, cartes);

  const minutesTotales = [...minutesByNode(donnees).values()].reduce((a, b) => a + b, 0);
  const revisees = cartes.filter((c) => c.lastReview !== null).length;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-8 sm:py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Tableau de bord</h1>

      <Panneau
        titre="Heures par niveau"
        note={`${fmtMinutes(minutesTotales)} réellement passées, tous nœuds confondus`}
      >
        <BarresHeures lignes={domaines} />
        <Tableau
          entetes={["niveau", "concepts acquis", "heures acquises", "estimé", "temps réel"]}
          lignes={domaines.map((d) => [
            d.titre,
            `${d.conceptsAcquis} / ${d.concepts}`,
            `${d.heuresAcquises} h`,
            `${d.heuresEstimees} h`,
            d.minutesReelles ? fmtMinutes(d.minutesReelles) : "—",
          ])}
        />
      </Panneau>

      <Panneau
        titre="Charge de révision, 30 jours"
        info="La première colonne cumule le retard et les cartes du jour."
        note={`${cartes.length} carte${cartes.length > 1 ? "s" : ""} dans l'ordonnanceur`}
      >
        {cartes.length === 0 ? (
          <Vide>
            aucune carte en base
          </Vide>
        ) : (
          <HistogrammeCharge points={charge} />
        )}
      </Panneau>

      <Panneau
        titre="Courbe d'oubli"
        info="Rétention moyenne prévue par l'ordonnanceur, pas mesurée : la formule FSRS appliquée aux stabilités actuelles."
        note={`prévision sur ${revisees} carte${revisees > 1 ? "s" : ""} déjà révisée${revisees > 1 ? "s" : ""}`}
      >
        {revisees === 0 ? (
          <Vide>
            aucune carte révisée
          </Vide>
        ) : (
          <CourbeRetention points={oubli} />
        )}
      </Panneau>

      <Panneau
        titre="Réussite par tag"
        info="Un exercice compte pour tous les tags de son nœud : les lignes ne s'additionnent pas."
        note={`${tentatives.length} tentative${tentatives.length > 1 ? "s" : ""} enregistrée${tentatives.length > 1 ? "s" : ""}`}
      >
        {tags.length === 0 ? (
          <Vide>
            aucune tentative enregistrée
          </Vide>
        ) : (
          <>
            <BarresReussite lignes={tags} />
            <p className="chrome text-muted mt-2">
              plein : seul · hachuré : avec indice · contour : échec ou abandon
            </p>
          </>
        )}
      </Panneau>

      <Panneau
        titre="Nœuds fragiles"
        info="Plus de la moitié des exercices réussis avec indice, une carte qui a rechuté deux fois, ou une carte d'un nœud acquis repassée sous le seuil de stabilité."
        note={`${fragiles.length} signalé${fragiles.length > 1 ? "s" : ""}`}
      >
        {fragiles.length === 0 ? (
          <Vide>
            rien à signaler
          </Vide>
        ) : (
          <ul className="chrome max-w-[70ch]">
            {fragiles.map((f) => (
              <li
                key={f.nodeId}
                className="border-line flex items-baseline gap-3 border-b py-2"
              >
                <span style={{ color: ETAT[f.etat].border }}>
                  {marqueur(f.etat)}
                </span>
                <Link href={`/maths/n/${f.nodeId}`} className="hover:text-accent">
                  {f.titre}
                </Link>
                <div className="grow" />
                <span className="text-muted">
                  {f.raisons.join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panneau>
    </main>
  );
}

function Panneau({
  titre,
  note,
  info,
  children,
}: {
  titre: string;
  note?: string;
  info?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mt-6 rounded-lg border border-line bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-2">
        <h2 className="text-base font-semibold tracking-tight">
          {titre}
          {info && <Info label={titre}>{info}</Info>}
        </h2>
        <div className="grow" />
        {note && <span className="chrome text-muted">{note}</span>}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Vide({ children }: { children: React.ReactNode }) {
  return <p className="chrome text-muted max-w-[70ch]">{children}</p>;
}

/** Doublure tabulaire : un graphique sans table n'est pas relisible. */
function Tableau({
  entetes,
  lignes,
}: {
  entetes: string[];
  lignes: (string | number)[][];
}) {
  return (
    <div className="mt-4 overflow-x-auto"><table className="chrome w-full max-w-[70ch]">
      <thead>
        <tr className="text-muted border-line border-b">
          {entetes.map((e, i) => (
            <th key={e} className={`py-1 font-medium ${i === 0 ? "text-left" : "text-right"}`}>
              {e}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {lignes.map((l, i) => (
          <tr key={i} className="border-line border-b">
            {l.map((c, j) => (
              <td
                key={j}
                className={`py-1 tabular-nums ${j === 0 ? "text-left" : "text-right"}`}
              >
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}
