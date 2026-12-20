import base64
import json
import os
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import requests

CLIENT_ID = os.environ.get("RTE_CLIENT_ID")
CLIENT_SECRET = os.environ.get("RTE_CLIENT_SECRET")
CHEMIN_FICHIER = "data_nucleaire_france.json"
CHEMIN_LIVE = "live.json"
URL_API_RTE = "https://digital.iservices.rte-france.com/open_api/actual_generation/v1/actual_generations_per_unit"
TZ_PARIS = ZoneInfo("Europe/Paris")
ANNEE_DEBUT_HISTORIQUE = 2020
MAX_BACKFILL_ANNEES = int(os.environ.get("MAX_BACKFILL_ANNEES", "4"))


def extraire_nom_centrale(nom_reacteur):
    nom_centrale = nom_reacteur.rsplit(" ", 1)[0].strip()
    if nom_centrale.endswith(" B"):
        nom_centrale = nom_centrale[:-2].strip()
    return nom_centrale


def requete_rte_avec_retry(headers, params, max_tentatives=3):
    for tentative in range(1, max_tentatives + 1):
        try:
            response = requests.get(URL_API_RTE, headers=headers, params=params, timeout=30)
        except requests.RequestException as exc:
            if tentative >= max_tentatives:
                raise
            attente = 2 * tentative
            print(f"   [↻] Erreur réseau ({exc}), nouvelle tentative dans {attente}s ({tentative}/{max_tentatives})...")
            time.sleep(attente)
            continue

        if response.status_code == 401 and CLIENT_ID and CLIENT_SECRET and tentative < max_tentatives:
            print("   [↻] Token OAuth expiré (HTTP 401), renouvellement...")
            nouveau_token = obtenir_token(CLIENT_ID, CLIENT_SECRET)
            headers["Authorization"] = f"Bearer {nouveau_token}"
            continue

        if response.status_code in (429, 500, 502, 503, 504) and tentative < max_tentatives:
            attente = 2 * tentative
            print(f"   [↻] HTTP {response.status_code}, nouvelle tentative dans {attente}s ({tentative}/{max_tentatives})...")
            time.sleep(attente)
            continue

        return response

    raise RuntimeError("Échec inattendu de requete_rte_avec_retry")


def parser_horodatage_paris(iso_str):
    dt = datetime.fromisoformat(iso_str)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=TZ_PARIS)
    return dt.astimezone(TZ_PARIS)


def obtenir_token(client_id, client_secret):
    if not client_id or not client_secret:
        raise ValueError("Les identifiants RTE_CLIENT_ID ou RTE_CLIENT_SECRET sont introuvables dans l'environnement.")

    credentials = f"{client_id}:{client_secret}"
    b64_credentials = base64.b64encode(credentials.encode()).decode()

    url = "https://digital.iservices.rte-france.com/token/oauth/"
    headers = {
        "Authorization": f"Basic {b64_credentials}",
        "Content-Type": "application/x-www-form-urlencoded",
    }

    response = requests.post(url, headers=headers, timeout=30)
    if response.status_code == 200:
        return response.json()["access_token"]
    raise Exception(f"Erreur d'authentification RTE: {response.text}")


def construire_tranches(date_debut, date_fin):
    tranches = []
    courant = date_debut
    while courant < date_fin:
        prochain = min(courant + timedelta(days=6), date_fin)
        api_debut = courant
        api_fin = prochain

        if (api_fin - api_debut).total_seconds() < 259200:
            api_debut = api_fin - timedelta(days=3)

        tranches.append({"api_debut": api_debut, "api_fin": api_fin, "vrai_debut": courant})
        courant = prochain
    return tranches


def interroger_periode_rte(
    headers,
    date_debut,
    date_fin,
    annee_cible,
    cache_brut_mensuel_mwh,
    statut_actuel_reacteurs=None,
    puissance_actuelle_reacteurs=None,
    inclure_borne_debut=False,
    limite_max_dt=None,
):
    tranches = construire_tranches(date_debut, date_fin)
    derniere_donnee_recue = date_debut
    derniere_mesure_unite = {}
    date_debut_ts = date_debut.timestamp()
    nb_nouveaux_releves = 0

    for idx, tranche in enumerate(tranches):
        api_debut = tranche["api_debut"]
        api_fin = tranche["api_fin"]
        str_debut = api_debut.astimezone(TZ_PARIS).isoformat(timespec="seconds")
        str_fin = api_fin.astimezone(TZ_PARIS).isoformat(timespec="seconds")

        params = {"start_date": str_debut, "end_date": str_fin}
        try:
            response = requete_rte_avec_retry(headers, params)
        except requests.RequestException as exc:
            print(f"   [!] Échec réseau définitif ({str_debut} -> {str_fin}): {exc}")
            continue

        if response.status_code != 200:
            print(f"   [!] Erreur API HTTP {response.status_code} ({str_debut} -> {str_fin}): {response.text}")
            if limite_max_dt is not None and api_fin > limite_max_dt:
                fallback_fin = limite_max_dt
                fallback_debut = api_debut
                if (fallback_fin - fallback_debut).total_seconds() < 259200:
                    fallback_debut = fallback_fin - timedelta(days=3)
                str_debut = fallback_debut.astimezone(TZ_PARIS).isoformat(timespec="seconds")
                str_fin = fallback_fin.astimezone(TZ_PARIS).isoformat(timespec="seconds")
                print(f"   [↺] Tentative de repli ({str_debut} -> {str_fin})...")
                try:
                    response = requete_rte_avec_retry(
                        headers,
                        {"start_date": str_debut, "end_date": str_fin},
                    )
                except requests.RequestException as exc:
                    print(f"   [!] Échec réseau du repli ({str_debut} -> {str_fin}): {exc}")
                    continue
                if response.status_code != 200:
                    print(f"   [!] Échec du repli HTTP {response.status_code} : {response.text}")
                    continue
                api_fin = fallback_fin
            else:
                continue

        data = response.json()
        vrai_debut_ts = tranche["vrai_debut"].timestamp()
        api_fin_ts = api_fin.timestamp()
        autoriser_egalite_debut = inclure_borne_debut and (idx == 0)

        for unite in data.get("actual_generations_per_unit", []):
            infos_unite = unite.get("unit", {})
            if infos_unite.get("production_type") == "NUCLEAR":
                nom_reacteur = infos_unite.get("name", "Inconnu")
                if nom_reacteur not in cache_brut_mensuel_mwh:
                    cache_brut_mensuel_mwh[nom_reacteur] = [0.0] * 12

                for releve in unite.get("values", []):
                    releve_dt = parser_horodatage_paris(releve["start_date"])
                    valeur_mw = float(releve.get("value", 0) or 0)

                    if releve_dt.year != annee_cible:
                        continue

                    if limite_max_dt is not None and releve_dt > limite_max_dt:
                        continue

                    releve_ts = releve_dt.timestamp()
                    if releve_ts > api_fin_ts:
                        continue

                    condition_debut = (
                        (releve_ts >= vrai_debut_ts)
                        if autoriser_egalite_debut
                        else (releve_ts > date_debut_ts and releve_ts > vrai_debut_ts)
                    )

                    if condition_debut:
                        nb_nouveaux_releves += 1
                        if releve_dt > derniere_donnee_recue:
                            derniere_donnee_recue = releve_dt
                        if valeur_mw > 0:
                            mois_idx = releve_dt.month - 1
                            cache_brut_mensuel_mwh[nom_reacteur][mois_idx] += valeur_mw

                    if releve_ts >= date_debut_ts:
                        prec = derniere_mesure_unite.get(nom_reacteur)
                        if prec is None or releve_dt >= prec[0]:
                            derniere_mesure_unite[nom_reacteur] = (releve_dt, valeur_mw)

        time.sleep(0.5)

    for nom_reacteur, (_, mw) in derniere_mesure_unite.items():
        if statut_actuel_reacteurs is not None:
            statut_actuel_reacteurs[nom_reacteur] = mw > 0
        if puissance_actuelle_reacteurs is not None:
            puissance_actuelle_reacteurs[nom_reacteur] = round(mw, 2) if mw > 0 else 0.0

    print(
        f"   ↳ {nb_nouveaux_releves} nouveaux relevés intégrés "
        f"({len(derniere_mesure_unite)} unités lues, dernier horodatage : {derniere_donnee_recue.isoformat()})"
    )

    return derniere_donnee_recue


def construire_resume_annuel(
    cache_brut_mensuel_mwh,
    dernier_horodatage,
    complet=False,
    backfill_q1_complet=True,
):
    production_par_reacteur = {}
    mensuel_par_centrale_mwh = {}
    mensuel_france_mwh = [0.0] * 12

    for nom_reacteur, mois_vals in cache_brut_mensuel_mwh.items():
        vals = [round(float(v), 2) for v in (mois_vals + [0.0] * 12)[:12]]
        cache_brut_mensuel_mwh[nom_reacteur] = vals
        total_r = round(sum(vals), 2)
        production_par_reacteur[nom_reacteur] = total_r

        nom_centrale = extraire_nom_centrale(nom_reacteur)
        if nom_centrale not in mensuel_par_centrale_mwh:
            mensuel_par_centrale_mwh[nom_centrale] = [0.0] * 12

        for m in range(12):
            mensuel_par_centrale_mwh[nom_centrale][m] += vals[m]
            mensuel_france_mwh[m] += vals[m]

    mensuel_par_centrale_twh = {
        centrale: [round(v / 1_000_000, 3) for v in sorted_vals]
        for centrale, sorted_vals in sorted(mensuel_par_centrale_mwh.items())
    }
    production_par_centrale_twh = {
        centrale: round(sum(vals) / 1_000_000, 3)
        for centrale, vals in mensuel_par_centrale_mwh.items()
    }
    production_par_centrale_twh = dict(
        sorted(production_par_centrale_twh.items(), key=lambda item: item[1], reverse=True)
    )
    total_france_mwh = sum(production_par_reacteur.values())

    return {
        "complet": complet,
        "backfill_q1_complet": backfill_q1_complet,
        "dernier_horodatage": dernier_horodatage,
        "total_france_twh": round(total_france_mwh / 1_000_000, 3),
        "mensuel_france_twh": [round(v / 1_000_000, 3) for v in mensuel_france_mwh],
        "production_par_centrale_twh": production_par_centrale_twh,
        "mensuel_par_centrale_twh": mensuel_par_centrale_twh,
        "cache_brut_mwh": production_par_reacteur,
        "cache_brut_mensuel_mwh": cache_brut_mensuel_mwh,
    }


def construire_payload_live(data_export):
    return {
        "annee_en_cours": data_export["annee_en_cours"],
        "derniere_mise_a_jour": data_export["derniere_mise_a_jour"],
        "horodatage_fin_recherche": data_export["horodatage_fin_recherche"],
        "total_france_twh": data_export["total_france_twh"],
        "nombre_centrales_actives": data_export["nombre_centrales_actives"],
        "nombre_reacteurs_total": data_export["nombre_reacteurs_total"],
        "nombre_reacteurs_en_production": data_export["nombre_reacteurs_en_production"],
        "puissance_totale_mw": data_export["puissance_totale_mw"],
        "production_par_centrale_twh": data_export["production_par_centrale_twh"],
        "cache_brut_mwh": data_export["cache_brut_mwh"],
        "cache_statut": data_export["cache_statut"],
        "cache_puissance_mw": data_export["cache_puissance_mw"],
    }


def lister_annees_historiques_manquantes(historique_annuel, annee_precedente):
    manquantes = []
    for an in range(annee_precedente - 1, ANNEE_DEBUT_HISTORIQUE - 1, -1):
        entry = historique_annuel.get(str(an))
        if not entry or not entry.get("complet", False):
            manquantes.append(an)
    return manquantes


def sauvegarder_fichiers_export(data_export, ecrire_live=True):
    with open(CHEMIN_FICHIER, "w", encoding="utf-8") as f:
        json.dump(data_export, f, ensure_ascii=False, indent=2)

    if ecrire_live:
        with open(CHEMIN_LIVE, "w", encoding="utf-8") as f:
            json.dump(construire_payload_live(data_export), f, ensure_ascii=False, separators=(",", ":"))


def backfill_annees_historiques(headers, annee_precedente, historique_annuel, callback_sauvegarde=None):
    annees_a_recuperer = lister_annees_historiques_manquantes(historique_annuel, annee_precedente)[:MAX_BACKFILL_ANNEES]
    if not annees_a_recuperer:
        return 0

    nb_ajoutees = 0
    for an in annees_a_recuperer:
        print(f"📚 Rattrapage historique complet pour {an}...")
        try:
            cache_mensuel_hist = {}
            debut_hist = datetime(an, 1, 1, tzinfo=TZ_PARIS)
            fin_hist = datetime(an + 1, 1, 1, tzinfo=TZ_PARIS)
            fin_reelle_hist = datetime(an, 12, 31, 23, 0, tzinfo=TZ_PARIS)

            dernier_dt_hist = interroger_periode_rte(
                headers,
                debut_hist,
                fin_hist,
                an,
                cache_mensuel_hist,
                statut_actuel_reacteurs=None,
                puissance_actuelle_reacteurs=None,
                inclure_borne_debut=True,
            )

            resume_hist = construire_resume_annuel(
                cache_mensuel_hist,
                dernier_dt_hist.astimezone(TZ_PARIS).isoformat(),
                complet=False,
                backfill_q1_complet=True,
            )
            est_complet = (dernier_dt_hist >= fin_reelle_hist and resume_hist["total_france_twh"] > 0)
            resume_hist["complet"] = est_complet

            if resume_hist["total_france_twh"] > 0:
                historique_annuel[str(an)] = resume_hist
                nb_ajoutees += 1
                etat_label = "complète" if est_complet else f"partielle (dernier : {dernier_dt_hist.isoformat()})"
                print(
                    f"✅ Historique {an} sauvegardé ({etat_label}) : "
                    f"{resume_hist['total_france_twh']} TWh ({len(resume_hist['production_par_centrale_twh'])} centrales)"
                )
                if callback_sauvegarde is not None:
                    callback_sauvegarde()
            else:
                print(f"⚠️ Aucune donnée exploitable reçue pour {an}, année ignorée pour cette exécution.")
        except Exception as exc:
            print(f"⚠️ Erreur lors du rattrapage historique {an} : {exc}")

    return nb_ajoutees


def consolider_annee_precedente(
    headers,
    annee_precedente,
    annee_en_cours,
    historique_annuel,
    statut_actuel_reacteurs,
    puissance_actuelle_reacteurs,
    reprise_explicite=None,
):
    str_annee_prec = str(annee_precedente)
    fin_annee_prec = datetime(annee_en_cours, 1, 1, tzinfo=TZ_PARIS)
    fin_reelle_prec = datetime(annee_precedente, 12, 31, 23, 0, tzinfo=TZ_PARIS)
    seuil_reprise_incrementale = datetime(annee_precedente, 12, 25, tzinfo=TZ_PARIS)

    entry_prec = historique_annuel.get(str_annee_prec)
    reprise_dt = reprise_explicite
    if reprise_dt is None and entry_prec:
        dernier_str = entry_prec.get("dernier_horodatage")
        if dernier_str:
            candidat = parser_horodatage_paris(dernier_str)
            if candidat.year == annee_precedente and candidat >= seuil_reprise_incrementale:
                reprise_dt = candidat

    if entry_prec and reprise_dt is not None:
        print(f"🔄 Clôture incrémentale de l'année {annee_precedente} ({reprise_dt} -> {fin_annee_prec})...")
        cache_mensuel_prec = entry_prec.get("cache_brut_mensuel_mwh", {})
        dernier_dt_prec = interroger_periode_rte(
            headers,
            reprise_dt,
            fin_annee_prec,
            annee_precedente,
            cache_mensuel_prec,
            statut_actuel_reacteurs=statut_actuel_reacteurs,
            puissance_actuelle_reacteurs=puissance_actuelle_reacteurs,
            inclure_borne_debut=False,
        )
    else:
        print(f"📊 Récupération de l'historique complet de l'année précédente ({annee_precedente})...")
        cache_mensuel_prec = {r: [0.0] * 12 for r in statut_actuel_reacteurs.keys()}
        debut_prec = datetime(annee_precedente, 1, 1, tzinfo=TZ_PARIS)
        dernier_dt_prec = interroger_periode_rte(
            headers,
            debut_prec,
            fin_annee_prec,
            annee_precedente,
            cache_mensuel_prec,
            statut_actuel_reacteurs=None,
            puissance_actuelle_reacteurs=None,
            inclure_borne_debut=True,
        )

    est_complet = dernier_dt_prec >= fin_reelle_prec
    historique_annuel[str_annee_prec] = construire_resume_annuel(
        cache_mensuel_prec,
        dernier_dt_prec.astimezone(TZ_PARIS).isoformat(),
        complet=est_complet,
        backfill_q1_complet=True,
    )
    etat_label = "complète" if est_complet else f"en attente du 31/12 23:00 (dernier : {dernier_dt_prec.isoformat()})"
    print(f"✅ Historique {annee_precedente} consolidé ({etat_label}) : {historique_annuel[str_annee_prec]['total_france_twh']} TWh")


def extraire_donnees_live():
    maintenant = datetime.now(TZ_PARIS).replace(minute=0, second=0, microsecond=0)
    annee_en_cours = maintenant.year
    annee_precedente = annee_en_cours - 1
    str_annee_cours = str(annee_en_cours)
    str_annee_prec = str(annee_precedente)

    anciennes_donnees = {}
    historique_annuel = {}
    statut_actuel_reacteurs = {}
    puissance_actuelle_reacteurs = {}

    if os.path.exists(CHEMIN_FICHIER):
        try:
            with open(CHEMIN_FICHIER, "r", encoding="utf-8") as f:
                anciennes_donnees = json.load(f)
            historique_annuel = anciennes_donnees.get("historique_annuel", {})
            statut_actuel_reacteurs = anciennes_donnees.get("cache_statut", {})
            puissance_actuelle_reacteurs = anciennes_donnees.get("cache_puissance_mw", {})
        except Exception as e:
            print(f"⚠️ Impossible de lire le cache. Erreur: {e}")

    marque_page_str = anciennes_donnees.get("horodatage_fin_recherche")
    date_debut = (
        parser_horodatage_paris(marque_page_str)
        if marque_page_str
        else datetime(annee_en_cours, 1, 1, tzinfo=TZ_PARIS)
    )

    besoin_backfill_prec = (
        str_annee_prec not in historique_annuel
        or not historique_annuel[str_annee_prec].get("complet", False)
    )
    besoin_backfill_q1_cours = (
        str_annee_cours in historique_annuel
        and not historique_annuel[str_annee_cours].get("backfill_q1_complet", True)
    )
    changement_annee = date_debut.year < annee_en_cours
    annees_hist_manquantes = lister_annees_historiques_manquantes(historique_annuel, annee_precedente)

    if (
        date_debut >= maintenant
        and not besoin_backfill_prec
        and not besoin_backfill_q1_cours
        and not changement_annee
        and not annees_hist_manquantes
    ):
        print("⏳ Les données sont déjà à jour.")
        return

    print("Obtention du token d'accès RTE...")
    token = obtenir_token(CLIENT_ID, CLIENT_SECRET)
    headers = {"Authorization": f"Bearer {token}"}

    besoin_maj_live = (
        date_debut < maintenant
        or besoin_backfill_prec
        or besoin_backfill_q1_cours
        or changement_annee
    )

    if besoin_maj_live:
        # 1 & 2. CLÔTURE SÉCURISÉE OU BACKFILL DE L'ANNÉE PRÉCÉDENTE (attend le relevé 31/12 23:00 avant complet=True)
        if date_debut.year == annee_precedente and str_annee_prec in historique_annuel:
            consolider_annee_precedente(
                headers,
                annee_precedente,
                annee_en_cours,
                historique_annuel,
                statut_actuel_reacteurs,
                puissance_actuelle_reacteurs,
                reprise_explicite=date_debut,
            )
            date_debut = datetime(annee_en_cours, 1, 1, tzinfo=TZ_PARIS)
        elif str_annee_prec not in historique_annuel or not historique_annuel[str_annee_prec].get("complet", False):
            consolider_annee_precedente(
                headers,
                annee_precedente,
                annee_en_cours,
                historique_annuel,
                statut_actuel_reacteurs,
                puissance_actuelle_reacteurs,
            )
            if date_debut.year < annee_en_cours:
                date_debut = datetime(annee_en_cours, 1, 1, tzinfo=TZ_PARIS)

        # 3. PRÉPARATION DE L'ANNÉE EN COURS
        if str_annee_cours not in historique_annuel or date_debut.year != annee_en_cours:
            date_debut = datetime(annee_en_cours, 1, 1, tzinfo=TZ_PARIS)
            cache_mensuel_cours = {r: [0.0] * 12 for r in statut_actuel_reacteurs.keys()}
            inclure_debut_cours = True
            backfill_q1_ok = True
        else:
            cache_mensuel_cours = historique_annuel[str_annee_cours].get("cache_brut_mensuel_mwh", {})
            inclure_debut_cours = False
            backfill_q1_ok = historique_annuel[str_annee_cours].get("backfill_q1_complet", True)

        # 3b. CONSOLIDATION EXACTE DU T1 DE L'ANNÉE EN COURS SI NÉCESSAIRE
        if not backfill_q1_ok:
            print(f"🔎 Consolidation exacte Janvier-Mars {annee_en_cours} depuis l'API RTE...")
            cache_q1 = {r: [0.0] * 12 for r in cache_mensuel_cours.keys()}
            interroger_periode_rte(
                headers,
                datetime(annee_en_cours, 1, 1, tzinfo=TZ_PARIS),
                datetime(annee_en_cours, 4, 1, tzinfo=TZ_PARIS),
                annee_en_cours,
                cache_q1,
                statut_actuel_reacteurs=None,
                puissance_actuelle_reacteurs=None,
                inclure_borne_debut=True,
            )
            for nom_r, vals_q1 in cache_q1.items():
                if nom_r not in cache_mensuel_cours:
                    cache_mensuel_cours[nom_r] = [0.0] * 12
                cache_mensuel_cours[nom_r][0] = vals_q1[0]
                cache_mensuel_cours[nom_r][1] = vals_q1[1]
                cache_mensuel_cours[nom_r][2] = vals_q1[2]
            backfill_q1_ok = True

        # 4. MISE À JOUR INCRÉMENTALE DE L'ANNÉE EN COURS
        # RTE publie les données horaires sur une fenêtre bornée à minuit du lendemain (J+1 00:00).
        derniere_donnee_recue = date_debut
        if date_debut < maintenant:
            fin_journee_courante = datetime(
                maintenant.year, maintenant.month, maintenant.day, tzinfo=TZ_PARIS
            ) + timedelta(days=1)
            print(f"⚡ Extraction incrémentale {annee_en_cours} ({date_debut} -> {fin_journee_courante}, max {maintenant})...")
            derniere_donnee_recue = interroger_periode_rte(
                headers,
                date_debut,
                fin_journee_courante,
                annee_en_cours,
                cache_mensuel_cours,
                statut_actuel_reacteurs=statut_actuel_reacteurs,
                puissance_actuelle_reacteurs=puissance_actuelle_reacteurs,
                inclure_borne_debut=inclure_debut_cours,
                limite_max_dt=maintenant,
            )

        horodatage_paris = derniere_donnee_recue.astimezone(TZ_PARIS)
        resume_cours = construire_resume_annuel(
            cache_mensuel_cours,
            horodatage_paris.isoformat(),
            complet=False,
            backfill_q1_complet=backfill_q1_ok,
        )
        historique_annuel[str_annee_cours] = resume_cours
        historique_trie = dict(sorted(historique_annuel.items()))

        nb_en_production = sum(1 for en_marche in statut_actuel_reacteurs.values() if en_marche)
        puissance_totale_mw = round(
            sum(
                mw
                for nom, mw in puissance_actuelle_reacteurs.items()
                if statut_actuel_reacteurs.get(nom, False) and mw > 0
            ),
            2,
        )

        data_export = {
            "annee_en_cours": annee_en_cours,
            "annee_precedente": annee_precedente,
            "annees_disponibles": list(historique_trie.keys()),
            "derniere_mise_a_jour": horodatage_paris.strftime("%d/%m/%Y à %H:%M"),
            "horodatage_fin_recherche": horodatage_paris.isoformat(),
            "total_france_twh": resume_cours["total_france_twh"],
            "nombre_centrales_actives": len(resume_cours["production_par_centrale_twh"]),
            "nombre_reacteurs_total": len(resume_cours["cache_brut_mwh"]),
            "nombre_reacteurs_en_production": nb_en_production,
            "puissance_totale_mw": puissance_totale_mw,
            "production_par_centrale_twh": resume_cours["production_par_centrale_twh"],
            "cache_brut_mwh": resume_cours["cache_brut_mwh"],
            "cache_statut": statut_actuel_reacteurs,
            "cache_puissance_mw": puissance_actuelle_reacteurs,
            "historique_annuel": historique_trie,
        }

        sauvegarder_fichiers_export(data_export, ecrire_live=True)
        print(f"\n✅ Live et {CHEMIN_LIVE} mis à jour ({annee_en_cours}). Marque-page placé à : {horodatage_paris}")
    else:
        data_export = dict(anciennes_donnees)
        horodatage_paris = date_debut

    # 5. RATTRAPAGE PROGRESSIF DES ANNÉES HISTORIQUES (ex. 2023 -> 2020)
    if annees_hist_manquantes:
        def _sauvegarder_progression_historique():
            hist_trie = dict(sorted(historique_annuel.items()))
            data_export["historique_annuel"] = hist_trie
            data_export["annees_disponibles"] = list(hist_trie.keys())
            sauvegarder_fichiers_export(data_export, ecrire_live=False)

        nb_hist = backfill_annees_historiques(
            headers,
            annee_precedente,
            historique_annuel,
            callback_sauvegarde=_sauvegarder_progression_historique,
        )
        print(f"\n📚 Rattrapage historique terminé : {nb_hist} année(s) ajoutée(s)/actualisée(s) (disponibles : {data_export.get('annees_disponibles', [])}).")


if __name__ == "__main__":
    extraire_donnees_live()
