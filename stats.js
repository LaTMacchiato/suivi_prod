(() => {
    const {
        formatFr1,
        formatFr2,
        afficherDateMaj,
        initialiserBoutonActualiser
    } = window.ProdCommon;

    const formatNumFr = formatFr2;
    const formatNum1 = formatFr1;

    const MOIS_LONGS = [
        'Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin',
        'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'
    ];

    const MOIS_COURTS = [
        'Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin',
        'Juil', 'Août', 'Sep', 'Oct', 'Nov', 'Déc'
    ];

    const MOIS_MOBILES = [
        'Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Jun',
        'Jul', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'
    ];

    const MQ_MOBILE = window.matchMedia('(max-width: 680px)');
    const estViewportMobile = () => MQ_MOBILE.matches;
    const NIVEAUX_ZOOM = [1, 1.5, 2, 3];

    let donneesGlobales = null;
    let anneesDisponiblesCache = [];
    let anneeEnCoursDonnees = new Date().getFullYear();
    let anneeAnalysee = anneeEnCoursDonnees;
    let anneeReference = anneeEnCoursDonnees - 1; // nombre ou 'avg'
    let centraleChoisie = '';
    let modeGraphique = 'mensuel'; // 'mensuel' | 'cumule' | 'ecarts'
    let modeTriClassement = 'evol'; // 'evol' | 'prod'
    let zoomGraphiqueIdx = 0;
    let selecteursInitialises = false;
    let contexteGraphique = null;

    function collecterNomsCentrales(data) {
        const nomsActifs = new Set(Object.keys(data.production_par_centrale_twh || {}));
        const tousSet = new Set(nomsActifs);
        Object.values(data.historique_annuel || {}).forEach((hist) => {
            Object.keys((hist && hist.production_par_centrale_twh) || {}).forEach((nom) => {
                tousSet.add(nom);
            });
        });
        return {
            tousNoms: Array.from(tousSet).sort((a, b) => a.localeCompare(b, 'fr')),
            nomsActifs
        };
    }

    function appliquerZoomGraphique() {
        const wrapper = document.getElementById('chart-svg-wrapper');
        const svg = wrapper ? wrapper.querySelector('svg') : null;
        const btnOut = document.getElementById('btn-zoom-out');
        const btnReset = document.getElementById('btn-zoom-reset');
        const btnIn = document.getElementById('btn-zoom-in');
        const facteur = NIVEAUX_ZOOM[zoomGraphiqueIdx] || 1;

        if (svg) {
            svg.style.width = facteur > 1 ? `${facteur * 100}%` : '100%';
        }
        if (wrapper) {
            wrapper.classList.toggle('is-zoomed', facteur > 1);
        }
        if (btnReset) {
            btnReset.textContent = `${String(facteur).replace('.', ',')}×`;
            btnReset.setAttribute('aria-label', `Zoom actuel ${String(facteur).replace('.', ',')}×, réinitialiser à 1×`);
        }
        if (btnOut) btnOut.disabled = zoomGraphiqueIdx === 0;
        if (btnIn) btnIn.disabled = zoomGraphiqueIdx >= NIVEAUX_ZOOM.length - 1;
    }

    function anneesComparablesPour(an) {
        return anneesDisponiblesCache.filter((a) => Number(a) !== Number(an));
    }

    function libelleReference(compact = false) {
        if (anneeReference === 'avg') {
            const comps = anneesComparablesPour(anneeAnalysee);
            if (comps.length >= 2) {
                const minAn = Math.min(...comps);
                const maxAn = Math.max(...comps);
                return compact ? `Moy. ${minAn}–${maxAn}` : `Moyenne ${minAn}–${maxAn}`;
            }
            return compact ? 'Moyenne' : 'Moyenne historique';
        }
        return String(anneeReference);
    }

    function obtenirInfosTemporelles(data, annee) {
        const estAnneeEnCoursReelle = (Number(annee) === Number(anneeEnCoursDonnees));
        const horodatage = data.horodatage_fin_recherche;

        if (!estAnneeEnCoursReelle) {
            return {
                moisActifIdx: 11,
                dernierMoisRevoluIdx: 11,
                estAnneeComplete: true,
                joursDansMoisEnCours: 0
            };
        }

        if (!horodatage) {
            const now = new Date();
            const moisIdx = now.getMonth();
            return {
                moisActifIdx: moisIdx,
                dernierMoisRevoluIdx: moisIdx - 1,
                estAnneeComplete: false,
                joursDansMoisEnCours: now.getDate()
            };
        }

        const dt = new Date(horodatage);
        const moisIdx = dt.getMonth();
        const estComplet = (moisIdx === 11 && dt.getDate() === 31 && dt.getHours() >= 23);

        return {
            moisActifIdx: estComplet ? 11 : moisIdx,
            dernierMoisRevoluIdx: estComplet ? 11 : moisIdx - 1,
            estAnneeComplete: estComplet,
            joursDansMoisEnCours: dt.getDate(),
            heuresDansMoisEnCours: dt.getHours()
        };
    }

    function extraireSerieUnique(data, anneeStr, nomCentrale) {
        const hist = data.historique_annuel && data.historique_annuel[String(anneeStr)];
        if (!hist) {
            return new Array(12).fill(0);
        }

        if (!nomCentrale) {
            return (hist.mensuel_france_twh || new Array(12).fill(0)).slice(0, 12);
        }

        const parCentrale = hist.mensuel_par_centrale_twh || {};
        const serie = parCentrale[nomCentrale];
        if (Array.isArray(serie)) {
            return serie.slice(0, 12).map((v) => Number(Number(v).toFixed(3)));
        }

        return new Array(12).fill(0);
    }

    function extraireSeriesMensuelles(data, anneeOrAvg, nomCentrale) {
        if (anneeOrAvg === 'avg') {
            const comps = anneesComparablesPour(anneeAnalysee);
            if (comps.length === 0) {
                return new Array(12).fill(0);
            }
            const sommes = new Array(12).fill(0);
            comps.forEach((an) => {
                const s = extraireSerieUnique(data, String(an), nomCentrale);
                for (let m = 0; m < 12; m++) {
                    sommes[m] += Number(s[m] || 0);
                }
            });
            return sommes.map((val) => Number((val / comps.length).toFixed(3)));
        }

        return extraireSerieUnique(data, String(anneeOrAvg), nomCentrale);
    }

    function calculerSerieCumulee(serieMensuelle, dernierMoisInclus = 11) {
        const cumul = [];
        let somme = 0;
        for (let m = 0; m < 12; m++) {
            if (m <= dernierMoisInclus) {
                somme += (serieMensuelle[m] || 0);
                cumul.push(Number(somme.toFixed(3)));
            } else {
                cumul.push(null);
            }
        }
        return cumul;
    }

    function formaterEvolution(valN, valRef) {
        if (!valRef || valRef <= 0) {
            return { textePct: 'N/A', texteDiff: '--', classe: 'evol-neutral', pctNum: -Infinity };
        }
        const diff = valN - valRef;
        const pct = (diff / valRef) * 100;
        const signe = diff >= 0 ? '+' : '';
        const classe = diff > 0.001 ? 'evol-up' : (diff < -0.001 ? 'evol-down' : 'evol-neutral');
        return {
            textePct: `${signe}${formatNum1(pct)} %`,
            texteDiff: `${signe}${formatNumFr(diff)} TWh`,
            classe,
            pctNum: pct
        };
    }

    function libellePerimetre() {
        if (!centraleChoisie) {
            return 'France entière (Toutes les centrales)';
        }
        return `Centrale : ${centraleChoisie}`;
    }

    function synchroniserUrlStats() {
        try {
            const url = new URL(window.location.href);

            if (centraleChoisie) {
                url.searchParams.set('centrale', centraleChoisie);
            } else {
                url.searchParams.delete('centrale');
            }

            if (Number(anneeAnalysee) !== Number(anneeEnCoursDonnees)) {
                url.searchParams.set('annee', String(anneeAnalysee));
            } else {
                url.searchParams.delete('annee');
            }

            const refParDefaut = Number(anneeAnalysee) - 1;
            if (anneeReference === 'avg') {
                url.searchParams.set('ref', 'avg');
            } else if (Number(anneeReference) !== refParDefaut) {
                url.searchParams.set('ref', String(anneeReference));
            } else {
                url.searchParams.delete('ref');
            }

            if (modeGraphique && modeGraphique !== 'mensuel') {
                url.searchParams.set('mode', modeGraphique);
            } else {
                url.searchParams.delete('mode');
            }

            const query = url.searchParams.toString();
            const nouvelleUrl = query ? `${url.pathname}?${query}${url.hash}` : `${url.pathname}${url.hash}`;
            window.history.replaceState(null, '', nouvelleUrl);
        } catch {
            // Ignorer si replaceState indisponible
        }
    }

    function appliquerParamsUrlInitial(nomsCentrales, anneesDispos) {
        try {
            const params = new URLSearchParams(window.location.search);

            const paramCentrale = params.get('centrale');
            if (paramCentrale) {
                const candidate = paramCentrale.toUpperCase();
                if (nomsCentrales.includes(candidate)) {
                    centraleChoisie = candidate;
                }
            }

            const paramAnnee = Number(params.get('annee'));
            if (paramAnnee && anneesDispos.includes(paramAnnee)) {
                anneeAnalysee = paramAnnee;
            }

            const paramRefStr = params.get('ref');
            if (paramRefStr === 'avg' && anneesDispos.length >= 3) {
                anneeReference = 'avg';
            } else {
                const paramRef = Number(paramRefStr);
                if (paramRef && anneesDispos.includes(paramRef) && paramRef !== anneeAnalysee) {
                    anneeReference = paramRef;
                }
            }

            const paramMode = params.get('mode');
            if (paramMode === 'mensuel' || paramMode === 'cumule' || paramMode === 'ecarts') {
                modeGraphique = paramMode;
            }
        } catch {
            // URLSearchParams indisponible
        }
    }

    function synchroniserBoutonsMode() {
        document.querySelectorAll('.chart-controls-grp .mode-btn').forEach((btn) => {
            const actif = btn.getAttribute('data-mode') === modeGraphique;
            btn.classList.toggle('active', actif);
            btn.setAttribute('aria-pressed', String(actif));
        });
    }

    function synchroniserBoutonsTriClassement() {
        document.querySelectorAll('[data-rank-sort]').forEach((btn) => {
            const actif = btn.getAttribute('data-rank-sort') === modeTriClassement;
            btn.classList.toggle('active', actif);
            btn.setAttribute('aria-pressed', String(actif));
        });
    }

    function initialiserSelecteurs(data) {
        const selectCentrale = document.getElementById('select-centrale');
        const selectAnneeAnalysee = document.getElementById('select-annee-analysee');
        const selectAnneeRef = document.getElementById('select-annee-ref');
        const btnReset = document.getElementById('btn-reset-global');

        if (!selectCentrale || !selectAnneeAnalysee || !selectAnneeRef) return;

        const { tousNoms: nomsCentrales, nomsActifs } = collecterNomsCentrales(data);

        anneesDisponiblesCache = (data.annees_disponibles || Object.keys(data.historique_annuel || {}))
            .map(Number)
            .sort((a, b) => b - a);

        if (!selecteursInitialises) {
            appliquerParamsUrlInitial(nomsCentrales, anneesDisponiblesCache);
        }

        if (!anneesDisponiblesCache.includes(Number(anneeAnalysee))) {
            anneeAnalysee = anneesDisponiblesCache[0] || new Date().getFullYear();
        }

        selectCentrale.innerHTML = '<option value="">⚡ France entière (Toutes les centrales)</option>';
        nomsCentrales.forEach((nom) => {
            const opt = document.createElement('option');
            opt.value = nom;
            opt.textContent = nomsActifs.has(nom)
                ? `Centrale de ${nom}`
                : `Centrale de ${nom} (historique)`;
            selectCentrale.appendChild(opt);
        });
        selectCentrale.value = centraleChoisie;

        function rafraichirOptionsAnnees() {
            selectAnneeAnalysee.innerHTML = '';
            anneesDisponiblesCache.forEach((an) => {
                const opt = document.createElement('option');
                opt.value = an;
                opt.textContent = `${an}${Number(an) === Number(anneeEnCoursDonnees) ? ' (en cours)' : ''}`;
                if (Number(an) === Number(anneeAnalysee)) opt.selected = true;
                selectAnneeAnalysee.appendChild(opt);
            });

            selectAnneeRef.innerHTML = '';
            const anneesComparables = anneesComparablesPour(anneeAnalysee);

            if (anneeReference === 'avg' && anneesComparables.length < 2) {
                anneeReference = anneesComparables[0] || (Number(anneeAnalysee) - 1);
            } else if (anneeReference !== 'avg' && !anneesComparables.includes(Number(anneeReference))) {
                const ideal = Number(anneeAnalysee) - 1;
                anneeReference = anneesComparables.includes(ideal)
                    ? ideal
                    : (anneesComparables[0] || ideal);
            }

            anneesComparables.forEach((an) => {
                const opt = document.createElement('option');
                opt.value = String(an);
                opt.textContent = `${an}`;
                if (anneeReference !== 'avg' && Number(an) === Number(anneeReference)) opt.selected = true;
                selectAnneeRef.appendChild(opt);
            });

            if (anneesComparables.length >= 2) {
                const minAn = Math.min(...anneesComparables);
                const maxAn = Math.max(...anneesComparables);
                const optAvg = document.createElement('option');
                optAvg.value = 'avg';
                optAvg.textContent = `Moyenne (${minAn}–${maxAn})`;
                if (anneeReference === 'avg') optAvg.selected = true;
                selectAnneeRef.appendChild(optAvg);
            }
        }

        rafraichirOptionsAnnees();
        synchroniserBoutonsMode();
        synchroniserBoutonsTriClassement();

        if (!selecteursInitialises) {
            selecteursInitialises = true;

            selectCentrale.addEventListener('change', (e) => {
                centraleChoisie = e.target.value;
                mettreAJourAffichagePerimetre();
                synchroniserUrlStats();
                rafraichirVueStatistiques();
            });

            selectAnneeAnalysee.addEventListener('change', (e) => {
                anneeAnalysee = Number(e.target.value);
                rafraichirOptionsAnnees();
                mettreAJourAffichageTitres();
                synchroniserUrlStats();
                rafraichirVueStatistiques();
            });

            selectAnneeRef.addEventListener('change', (e) => {
                const val = e.target.value;
                anneeReference = val === 'avg' ? 'avg' : Number(val);
                mettreAJourAffichageTitres();
                synchroniserUrlStats();
                rafraichirVueStatistiques();
            });

            if (btnReset) {
                btnReset.addEventListener('click', () => {
                    centraleChoisie = '';
                    selectCentrale.value = '';
                    mettreAJourAffichagePerimetre();
                    synchroniserUrlStats();
                    rafraichirVueStatistiques();
                });
            }

            document.querySelectorAll('.chart-controls-grp .mode-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    modeGraphique = btn.getAttribute('data-mode') || 'mensuel';
                    synchroniserBoutonsMode();
                    synchroniserUrlStats();
                    rafraichirVueStatistiques();
                });
            });

            document.querySelectorAll('[data-rank-sort]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    modeTriClassement = btn.getAttribute('data-rank-sort') || 'evol';
                    synchroniserBoutonsTriClassement();
                    if (donneesGlobales) {
                        remplirClassementCentrales(
                            donneesGlobales,
                            obtenirInfosTemporelles(donneesGlobales, anneeAnalysee)
                        );
                    }
                });
            });

            const btnExportSvg = document.getElementById('btn-export-svg');
            if (btnExportSvg) {
                btnExportSvg.addEventListener('click', exporterSvg);
            }

            const btnExportCsv = document.getElementById('btn-export-csv');
            if (btnExportCsv) {
                btnExportCsv.addEventListener('click', exporterCsv);
            }

            const btnMobileFilters = document.getElementById('btn-mobile-stats-filters');
            const filterCard = document.getElementById('stats-filter-card');
            if (btnMobileFilters && filterCard) {
                btnMobileFilters.addEventListener('click', () => {
                    const ouvert = filterCard.classList.toggle('is-filters-open');
                    btnMobileFilters.setAttribute('aria-expanded', String(ouvert));
                });
            }

            const btnZoomOut = document.getElementById('btn-zoom-out');
            const btnZoomReset = document.getElementById('btn-zoom-reset');
            const btnZoomIn = document.getElementById('btn-zoom-in');
            if (btnZoomOut) {
                btnZoomOut.addEventListener('click', () => {
                    if (zoomGraphiqueIdx > 0) {
                        zoomGraphiqueIdx -= 1;
                        appliquerZoomGraphique();
                    }
                });
            }
            if (btnZoomReset) {
                btnZoomReset.addEventListener('click', () => {
                    zoomGraphiqueIdx = 0;
                    appliquerZoomGraphique();
                });
            }
            if (btnZoomIn) {
                btnZoomIn.addEventListener('click', () => {
                    if (zoomGraphiqueIdx < NIVEAUX_ZOOM.length - 1) {
                        zoomGraphiqueIdx += 1;
                        appliquerZoomGraphique();
                    }
                });
            }

            MQ_MOBILE.addEventListener('change', () => {
                if (donneesGlobales) rafraichirVueStatistiques();
            });
        }

        mettreAJourAffichagePerimetre();
        mettreAJourAffichageTitres();
    }

    function mettreAJourResumeFiltresMobile() {
        const resumeEl = document.getElementById('stats-mobile-filter-summary');
        if (!resumeEl) return;
        const perimetre = centraleChoisie || 'France entière';
        resumeEl.textContent = `${perimetre} · ${anneeAnalysee} vs ${libelleReference(true)}`;
    }

    function mettreAJourAffichagePerimetre() {
        const btnReset = document.getElementById('btn-reset-global');
        const badge = document.getElementById('perimetre-badge');
        const tableLabel = document.getElementById('table-perimetre-label');
        const texte = libellePerimetre();

        if (badge) badge.textContent = texte;
        if (tableLabel) tableLabel.textContent = texte;
        if (btnReset) {
            btnReset.classList.toggle('is-active', !centraleChoisie);
        }
        mettreAJourResumeFiltresMobile();
    }

    function mettreAJourAffichageTitres() {
        const refTxt = libelleReference(false);
        const refCompact = libelleReference(true);
        const titre = `Statistiques ${anneeAnalysee} vs ${refTxt}`;
        document.title = `${titre} — Production nucléaire française`;

        const h1El = document.getElementById('stats-titre-annee');
        if (h1El) h1El.textContent = titre;

        const thN = document.getElementById('th-annee-n');
        if (thN) thN.textContent = `${anneeAnalysee} (TWh)`;

        const thRef = document.getElementById('th-annee-n1');
        if (thRef) thRef.textContent = `${refCompact} (TWh)`;

        const rankTitle = document.getElementById('ranking-section-title');
        if (rankTitle) rankTitle.textContent = `Classement des centrales (${anneeAnalysee} vs ${refCompact})`;

        mettreAJourResumeFiltresMobile();
        mettreAJourLegende();
    }

    function mettreAJourLegende() {
        const legendeEl = document.getElementById('chart-legend');
        if (!legendeEl) return;
        const refCompact = libelleReference(true);

        if (modeGraphique === 'ecarts') {
            legendeEl.innerHTML = `
                <span class="legend-item">
                    <span class="legend-swatch-pos"></span>
                    <span>Surplus ${anneeAnalysee} vs ${refCompact}</span>
                </span>
                <span class="legend-item">
                    <span class="legend-swatch-neg"></span>
                    <span>Déficit ${anneeAnalysee} vs ${refCompact}</span>
                </span>
            `;
        } else {
            legendeEl.innerHTML = `
                <span class="legend-item">
                    <span class="legend-line legend-line-current"></span>
                    <span>Année ${anneeAnalysee}</span>
                </span>
                <span class="legend-item">
                    <span class="legend-line legend-line-prev"></span>
                    <span>${anneeReference === 'avg' ? refCompact : `Année ${anneeReference}`}</span>
                </span>
            `;
        }
    }

    function mettreAJourKPIs(serieN, serieRef, infosTemp) {
        const { moisActifIdx, dernierMoisRevoluIdx, estAnneeComplete, joursDansMoisEnCours } = infosTemp;
        const estJanvierEnCours = !estAnneeComplete && dernierMoisRevoluIdx < 0;
        const refCompact = libelleReference(true);
        const total12MoisRef = serieRef.reduce((acc, v) => acc + (v || 0), 0);

        const evolPctEl = document.getElementById('kpi-evol-pct');
        const extraOngoingEl = document.getElementById('kpi-extra-ongoing');
        const projEl = document.getElementById('kpi-projection');
        const partBadgeEl = document.getElementById('perimetre-part-badge');
        const progressBar = document.getElementById('kpi-progress-bar');

        if (estJanvierEnCours) {
            const valJanvN = serieN[0] || 0;
            const valJanvRef = serieRef[0] || 0;

            document.getElementById('kpi-title-cumul-n').textContent = `Cumul ${anneeAnalysee} (Janvier en cours — ${joursDansMoisEnCours} j)`;
            document.getElementById('kpi-val-cumul-n').innerHTML = `${formatNumFr(valJanvN)}<span class="kpi-unit">TWh</span>`;

            evolPctEl.textContent = 'Mois en cours';
            evolPctEl.className = 'evol-pill evol-neutral';
            document.getElementById('kpi-evol-diff').textContent = `Janvier ${refCompact} complet : ${formatNumFr(valJanvRef)} TWh`;

            if (extraOngoingEl) extraOngoingEl.textContent = '';
            if (projEl) projEl.hidden = true;

            document.getElementById('kpi-title-ref-n1').textContent = `Référence ${refCompact} (Janvier complet)`;
            document.getElementById('kpi-val-comparable-n1').innerHTML = `${formatNumFr(valJanvRef)}<span class="kpi-unit">TWh</span>`;
            document.getElementById('kpi-val-total-n1').textContent = `Total annuel complet ${refCompact} (12 mois) : ${formatNumFr(total12MoisRef)} TWh`;

            if (progressBar) {
                const pct = total12MoisRef > 0 ? Math.min(100, (valJanvN / total12MoisRef) * 100) : 0;
                progressBar.style.width = `${pct.toFixed(1)}%`;
            }

            document.getElementById('kpi-title-moyenne').textContent = `Moyenne mensuelle ${anneeAnalysee}`;
            document.getElementById('kpi-val-moyenne-n').innerHTML = `--<span class="kpi-unit">TWh / mois</span>`;
            document.getElementById('kpi-sub-record').textContent = `Disponible dès février ${anneeAnalysee}`;

            if (partBadgeEl && donneesGlobales) {
                if (centraleChoisie) {
                    const serieFranceN = extraireSeriesMensuelles(donneesGlobales, String(anneeAnalysee), '');
                    const cumulFrance = serieFranceN[0] || 0;
                    if (cumulFrance > 0) {
                        partBadgeEl.textContent = `${formatNum1((valJanvN / cumulFrance) * 100)} % du parc national`;
                        partBadgeEl.hidden = false;
                    } else {
                        partBadgeEl.hidden = true;
                    }
                } else {
                    partBadgeEl.hidden = true;
                }
            }
            return;
        }

        const limiteComparaison = estAnneeComplete ? 11 : dernierMoisRevoluIdx;
        let cumulNRevolu = 0;
        let cumulRefComparable = 0;
        for (let m = 0; m <= limiteComparaison; m++) {
            cumulNRevolu += (serieN[m] || 0);
            cumulRefComparable += (serieRef[m] || 0);
        }

        const evol = formaterEvolution(cumulNRevolu, cumulRefComparable);
        const labelPeriode = estAnneeComplete
            ? '12 mois complets'
            : `Janv. – ${MOIS_COURTS[dernierMoisRevoluIdx]}`;

        document.getElementById('kpi-title-cumul-n').textContent = `Cumul ${anneeAnalysee} (${labelPeriode})`;
        document.getElementById('kpi-val-cumul-n').innerHTML = `${formatNumFr(cumulNRevolu)}<span class="kpi-unit">TWh</span>`;

        evolPctEl.textContent = evol.textePct;
        evolPctEl.className = `evol-pill ${evol.classe}`;
        document.getElementById('kpi-evol-diff').textContent = `${evol.texteDiff} vs ${refCompact} (même période)`;

        if (extraOngoingEl) {
            if (!estAnneeComplete && moisActifIdx > dernierMoisRevoluIdx) {
                const valMoisEnCours = serieN[moisActifIdx] || 0;
                extraOngoingEl.textContent = `+ ${formatNumFr(valMoisEnCours)} TWh en cours en ${MOIS_LONGS[moisActifIdx]} (${joursDansMoisEnCours} j)`;
            } else {
                extraOngoingEl.textContent = '';
            }
        }

        const nbMoisComplets = estAnneeComplete ? 12 : Math.max(0, dernierMoisRevoluIdx + 1);
        if (projEl) {
            if (!estAnneeComplete && nbMoisComplets >= 2 && cumulRefComparable > 0 && total12MoisRef > 0) {
                const projection = total12MoisRef * (cumulNRevolu / cumulRefComparable);
                projEl.textContent = `Projection fin ${anneeAnalysee} : ~${formatNumFr(projection)} TWh (est.)`;
                projEl.hidden = false;
            } else {
                projEl.hidden = true;
            }
        }

        if (partBadgeEl && donneesGlobales) {
            if (centraleChoisie) {
                const serieFranceN = extraireSeriesMensuelles(donneesGlobales, String(anneeAnalysee), '');
                let cumulFrance = 0;
                for (let m = 0; m <= limiteComparaison; m++) {
                    cumulFrance += (serieFranceN[m] || 0);
                }
                if (cumulFrance > 0) {
                    const partPct = (cumulNRevolu / cumulFrance) * 100;
                    partBadgeEl.textContent = `${formatNum1(partPct)} % du parc national`;
                    partBadgeEl.hidden = false;
                } else {
                    partBadgeEl.hidden = true;
                }
            } else {
                partBadgeEl.hidden = true;
            }
        }

        document.getElementById('kpi-title-ref-n1').textContent = `Référence ${refCompact} (${labelPeriode})`;
        document.getElementById('kpi-val-comparable-n1').innerHTML = `${formatNumFr(cumulRefComparable)}<span class="kpi-unit">TWh</span>`;
        document.getElementById('kpi-val-total-n1').textContent = `Total annuel complet ${refCompact} (12 mois) : ${formatNumFr(total12MoisRef)} TWh`;

        const pctTotalRef = total12MoisRef > 0 ? Math.min(100, (cumulNRevolu / total12MoisRef) * 100) : 0;
        if (progressBar) {
            progressBar.style.width = `${pctTotalRef.toFixed(1)}%`;
        }

        const moyenneMensuelleN = cumulNRevolu / Math.max(1, nbMoisComplets);

        let maxVal = -1;
        let maxMoisIdx = 0;
        for (let m = 0; m <= limiteComparaison; m++) {
            if ((serieN[m] || 0) > maxVal) {
                maxVal = serieN[m] || 0;
                maxMoisIdx = m;
            }
        }

        document.getElementById('kpi-title-moyenne').textContent = `Moyenne mensuelle ${anneeAnalysee}`;
        document.getElementById('kpi-val-moyenne-n').innerHTML = `${formatNumFr(moyenneMensuelleN)}<span class="kpi-unit">TWh / mois</span>`;
        document.getElementById('kpi-sub-record').textContent =
            `Pic ${anneeAnalysee} : ${MOIS_LONGS[maxMoisIdx]} (${formatNumFr(maxVal)} TWh)`;
    }

    function mettreAJourBandeauSurvol(moisIdx, serieAfficheeN, serieAfficheeRef, infosTemp) {
        const banner = document.getElementById('chart-hover-banner');
        if (!banner) return;
        const refCompact = libelleReference(true);

        if (moisIdx === null || moisIdx < 0 || moisIdx > 11) {
            banner.innerHTML = `Survolez ou sélectionnez un mois pour comparer <strong>${anneeAnalysee}</strong> et <strong>${refCompact}</strong>.`;
            return;
        }

        const nomMois = MOIS_LONGS[moisIdx];
        const valRef = serieAfficheeRef[moisIdx];
        const valN = serieAfficheeN[moisIdx];
        const typeLabel = modeGraphique === 'cumule'
            ? 'Cumul à fin'
            : (modeGraphique === 'ecarts' ? 'Écart mensuel' : 'Production');

        if (moisIdx > infosTemp.moisActifIdx || valN === null) {
            banner.innerHTML = `
                <strong>${nomMois}</strong> (${typeLabel}) —
                <span class="banner-n1">${refCompact} : <strong>${formatNumFr(valRef)} TWh</strong></span> ·
                <span class="banner-future">${anneeAnalysee} : <em>Mois à venir</em></span>
            `;
            return;
        }

        const estMoisEnCoursPartiel = (!infosTemp.estAnneeComplete && moisIdx === infosTemp.moisActifIdx);
        if (estMoisEnCoursPartiel) {
            banner.innerHTML = `
                <strong>${nomMois}</strong> (${typeLabel}) —
                <span class="banner-n">${anneeAnalysee} : <strong>${formatNumFr(valN)} TWh</strong> (partiel, ${infosTemp.joursDansMoisEnCours} j)</span> ·
                <span class="banner-n1">${refCompact} (mois complet) : <strong>${formatNumFr(valRef)} TWh</strong></span>
                <span class="evol-pill evol-neutral">Mois en cours de consolidation</span>
            `;
            return;
        }

        const evol = formaterEvolution(valN, valRef);
        banner.innerHTML = `
            <strong>${nomMois}</strong> (${typeLabel}) —
            <span class="banner-n">${anneeAnalysee} : <strong>${formatNumFr(valN)} TWh</strong></span> vs
            <span class="banner-n1">${refCompact} : <strong>${formatNumFr(valRef)} TWh</strong></span>
            <span class="evol-pill ${evol.classe}">${evol.textePct} (${evol.texteDiff})</span>
        `;
    }

    function activerSurvolMois(moisIdx) {
        if (!contexteGraphique) return;
        const { xCoords, serieBandeauN, serieBandeauRef, infosTemp } = contexteGraphique;

        const guide = document.getElementById('svg-hover-guide');
        if (guide && xCoords[moisIdx] !== undefined) {
            const x = xCoords[moisIdx].toFixed(1);
            guide.setAttribute('x1', x);
            guide.setAttribute('x2', x);
            guide.setAttribute('visibility', 'visible');
        }

        const svg = document.querySelector('#chart-svg-wrapper svg');
        if (svg) {
            svg.querySelectorAll('.chart-dot-prev').forEach((dot) => {
                dot.setAttribute('r', Number(dot.getAttribute('data-month')) === moisIdx ? '6' : '4');
            });
            svg.querySelectorAll('.chart-dot-current').forEach((dot) => {
                dot.setAttribute('r', Number(dot.getAttribute('data-month')) === moisIdx ? '7' : '5');
            });
            svg.querySelectorAll('.chart-month-label').forEach((lbl) => {
                lbl.classList.toggle('is-active', Number(lbl.getAttribute('data-month')) === moisIdx);
            });
            svg.querySelectorAll('.chart-bar-item').forEach((bar) => {
                bar.classList.toggle('is-active', Number(bar.getAttribute('data-month')) === moisIdx);
            });
        }

        document.querySelectorAll('#stats-table-body tr[data-month]').forEach((tr) => {
            tr.classList.toggle('row-highlighted', Number(tr.getAttribute('data-month')) === moisIdx);
        });

        mettreAJourBandeauSurvol(moisIdx, serieBandeauN, serieBandeauRef, infosTemp);
    }

    function desactiverSurvolMois() {
        if (!contexteGraphique) return;
        const { serieBandeauN, serieBandeauRef, infosTemp, moisCibleDefaut } = contexteGraphique;

        const guide = document.getElementById('svg-hover-guide');
        if (guide) {
            guide.setAttribute('visibility', 'hidden');
        }

        const svg = document.querySelector('#chart-svg-wrapper svg');
        if (svg) {
            svg.querySelectorAll('.chart-dot-prev').forEach((dot) => dot.setAttribute('r', '4'));
            svg.querySelectorAll('.chart-dot-current').forEach((dot) => dot.setAttribute('r', '5'));
            svg.querySelectorAll('.chart-month-label').forEach((lbl) => lbl.classList.remove('is-active'));
            svg.querySelectorAll('.chart-bar-item').forEach((bar) => bar.classList.remove('is-active'));
        }

        document.querySelectorAll('#stats-table-body tr[data-month]').forEach((tr) => {
            tr.classList.remove('row-highlighted');
        });

        mettreAJourBandeauSurvol(moisCibleDefaut, serieBandeauN, serieBandeauRef, infosTemp);
    }

    function dessinerGraphiqueCourbes(serieMensuelleN, serieMensuelleRef, infosTemp) {
        const wrapper = document.getElementById('chart-svg-wrapper');
        if (!wrapper) return;

        const { moisActifIdx, dernierMoisRevoluIdx, estAnneeComplete } = infosTemp;
        const refCompact = libelleReference(true);

        const serieN = modeGraphique === 'cumule'
            ? calculerSerieCumulee(serieMensuelleN, moisActifIdx)
            : serieMensuelleN.map((v, i) => (i <= moisActifIdx ? v : null));

        const serieRef = modeGraphique === 'cumule'
            ? calculerSerieCumulee(serieMensuelleRef, 11)
            : serieMensuelleRef.slice(0, 12);

        const toutesValeurs = [
            ...serieN.filter((v) => v !== null),
            ...serieRef.filter((v) => v !== null)
        ];
        const maxBrut = Math.max(...toutesValeurs, 1);
        const maxY = Math.ceil(maxBrut * 1.12 * 10) / 10;

        const isMobile = estViewportMobile();
        const labelsMois = isMobile ? MOIS_MOBILES : MOIS_COURTS;
        const width = isMobile ? 400 : 920;
        const height = isMobile ? 260 : 340;
        const padLeft = isMobile ? 38 : 66;
        const padRight = isMobile ? 10 : 28;
        const padTop = isMobile ? 24 : 26;
        const padBottom = isMobile ? 34 : 46;
        const plotW = width - padLeft - padRight;
        const plotH = height - padTop - padBottom;

        const xCoord = (m) => padLeft + (m / 11) * plotW;
        const yCoord = (val) => padTop + plotH - (Math.max(0, val) / maxY) * plotH;
        const xCoords = Array.from({ length: 12 }, (_, m) => xCoord(m));

        let gridLinesHtml = isMobile
            ? `<text x="${padLeft - 6}" y="13" text-anchor="end" class="chart-axis-unit">TWh</text>`
            : '';
        const nbGraduations = 5;
        for (let i = 0; i <= nbGraduations; i++) {
            const ratio = i / nbGraduations;
            const valY = maxY * (1 - ratio);
            const y = padTop + ratio * plotH;
            const labelY = isMobile
                ? (valY >= 10 ? String(Math.round(valY)) : formatNum1(valY))
                : `${formatNum1(valY)} TWh`;
            gridLinesHtml += `
                <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" class="chart-grid-line" />
                <text x="${padLeft - (isMobile ? 6 : 10)}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-label">${labelY}</text>
            `;
        }

        const pointsRef = serieRef.map((v, m) => `${xCoords[m].toFixed(1)},${yCoord(v).toFixed(1)}`);
        const pathRef = `M ${pointsRef.join(' L ')}`;

        const limiteSolide = estAnneeComplete ? 11 : dernierMoisRevoluIdx;
        const coordsSolides = [];
        for (let m = 0; m <= limiteSolide; m++) {
            if (serieN[m] !== null && m >= 0) {
                coordsSolides.push({ m, x: xCoords[m], y: yCoord(serieN[m]) });
            }
        }

        let pathNSolide = '';
        let areaNSolide = '';
        if (coordsSolides.length > 0) {
            const pts = coordsSolides.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`);
            pathNSolide = `M ${pts.join(' L ')}`;
            const firstX = coordsSolides[0].x.toFixed(1);
            const lastX = coordsSolides[coordsSolides.length - 1].x.toFixed(1);
            const baseLineY = (padTop + plotH).toFixed(1);
            areaNSolide = `M ${firstX},${baseLineY} L ${pts.join(' L ')} L ${lastX},${baseLineY} Z`;
        }

        let pathNEnCours = '';
        if (!estAnneeComplete && moisActifIdx > dernierMoisRevoluIdx && coordsSolides.length > 0) {
            const dernierSolide = coordsSolides[coordsSolides.length - 1];
            const ptActif = `${xCoords[moisActifIdx].toFixed(1)},${yCoord(serieN[moisActifIdx]).toFixed(1)}`;
            pathNEnCours = `M ${dernierSolide.x.toFixed(1)},${dernierSolide.y.toFixed(1)} L ${ptActif}`;
        }

        let pointsHtml = `<line id="svg-hover-guide" x1="0" y1="${padTop}" x2="0" y2="${padTop + plotH}" class="chart-hover-guide" visibility="hidden" />`;
        let hitZonesHtml = '';
        const stepW = plotW / 11;

        const rPrev = isMobile ? '3.2' : '4';
        const rCurr = isMobile ? '4.2' : '5';

        for (let m = 0; m < 12; m++) {
            const cx = xCoords[m];
            const cyRef = yCoord(serieRef[m]);

            pointsHtml += `<circle cx="${cx.toFixed(1)}" cy="${cyRef.toFixed(1)}" r="${rPrev}" class="chart-dot-prev" data-month="${m}" />`;

            if (m <= moisActifIdx && serieN[m] !== null) {
                const cyN = yCoord(serieN[m]);
                const estMoisCourant = (!estAnneeComplete && m === moisActifIdx);
                const classePoint = estMoisCourant ? 'chart-dot-current is-ongoing' : 'chart-dot-current';
                pointsHtml += `<circle cx="${cx.toFixed(1)}" cy="${cyN.toFixed(1)}" r="${rCurr}" class="${classePoint}" data-month="${m}" />`;
            }

            pointsHtml += `<text x="${cx.toFixed(1)}" y="${height - (isMobile ? 10 : 14)}" text-anchor="middle" class="chart-month-label" data-month="${m}">${labelsMois[m]}</text>`;

            const zoneX = Math.max(padLeft - stepW / 2, cx - stepW / 2);
            hitZonesHtml += `
                <rect
                    x="${zoneX.toFixed(1)}"
                    y="${padTop}"
                    width="${stepW.toFixed(1)}"
                    height="${plotH}"
                    class="chart-hit-zone"
                    data-month="${m}"
                    tabindex="0"
                    role="button"
                    aria-label="${MOIS_LONGS[m]} : ${serieN[m] !== null ? `${formatNumFr(serieN[m])} TWh en ${anneeAnalysee}` : 'Mois à venir'} contre ${formatNumFr(serieRef[m])} TWh (${refCompact})"
                />
            `;
        }

        wrapper.innerHTML = `
            <svg viewBox="0 0 ${width} ${height}" class="stats-svg${isMobile ? ' is-mobile' : ''}" role="img" aria-label="Courbe comparative de production sur 12 mois entre ${anneeAnalysee} et ${refCompact}">
                <defs>
                    <linearGradient id="edfAreaGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#005BBB" stop-opacity="0.24" />
                        <stop offset="100%" stop-color="#005BBB" stop-opacity="0.01" />
                    </linearGradient>
                </defs>
                ${gridLinesHtml}
                ${areaNSolide ? `<path d="${areaNSolide}" fill="url(#edfAreaGrad)" />` : ''}
                <path d="${pathRef}" class="chart-path-prev" fill="none" />
                ${pathNSolide ? `<path d="${pathNSolide}" class="chart-path-current" fill="none" />` : ''}
                ${pathNEnCours ? `<path d="${pathNEnCours}" class="chart-path-ongoing-dash" fill="none" />` : ''}
                ${pointsHtml}
                ${hitZonesHtml}
            </svg>
        `;

        const moisCibleDefaut = (estAnneeComplete || dernierMoisRevoluIdx < 0)
            ? moisActifIdx
            : dernierMoisRevoluIdx;

        contexteGraphique = {
            xCoords,
            serieBandeauN: serieN,
            serieBandeauRef: serieRef,
            infosTemp,
            moisCibleDefaut
        };
    }

    function dessinerGraphiqueEcarts(serieMensuelleN, serieMensuelleRef, infosTemp) {
        const wrapper = document.getElementById('chart-svg-wrapper');
        if (!wrapper) return;

        const { moisActifIdx, dernierMoisRevoluIdx, estAnneeComplete } = infosTemp;
        const refCompact = libelleReference(true);
        const isMobile = estViewportMobile();
        const labelsMois = isMobile ? MOIS_MOBILES : MOIS_COURTS;
        const formaterLabelBarre = (!isMobile && centraleChoisie) ? formatNumFr : formatNum1;

        const ecarts = [];
        for (let m = 0; m < 12; m++) {
            const estRevolu = estAnneeComplete || m <= dernierMoisRevoluIdx;
            if (estRevolu) {
                ecarts.push(Number(((serieMensuelleN[m] || 0) - (serieMensuelleRef[m] || 0)).toFixed(3)));
            } else {
                ecarts.push(null);
            }
        }

        const absVals = ecarts.filter((v) => v !== null).map(Math.abs);
        const maxAbs = Math.max(...absVals, 0.2);
        const maxBound = Math.ceil(maxAbs * 1.22 * 10) / 10;

        const width = isMobile ? 400 : 920;
        const height = isMobile ? 260 : 340;
        const padLeft = isMobile ? 40 : 72;
        const padRight = isMobile ? 10 : 28;
        const padTop = isMobile ? 28 : 32;
        const padBottom = isMobile ? 34 : 46;
        const plotW = width - padLeft - padRight;
        const plotH = height - padTop - padBottom;

        const stepW = plotW / 12;
        const xCoord = (m) => padLeft + stepW * (m + 0.5);
        const xCoords = Array.from({ length: 12 }, (_, m) => xCoord(m));
        const yCoord = (val) => padTop + ((maxBound - val) / (2 * maxBound)) * plotH;
        const yZero = yCoord(0);

        let gridLinesHtml = isMobile
            ? `<text x="${padLeft - 6}" y="13" text-anchor="end" class="chart-axis-unit">TWh</text>`
            : '';
        const graduations = [maxBound, maxBound / 2, 0, -maxBound / 2, -maxBound];
        graduations.forEach((valY) => {
            const y = yCoord(valY);
            const estZero = Math.abs(valY) < 0.0001;
            const signe = valY > 0 ? '+' : '';
            const labelY = isMobile
                ? `${signe}${formatNum1(valY)}`
                : `${signe}${formatNum1(valY)} TWh`;
            gridLinesHtml += `
                <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" class="${estZero ? 'chart-zero-line' : 'chart-grid-line'}" />
                <text x="${padLeft - (isMobile ? 6 : 10)}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis-label">${labelY}</text>
            `;
        });

        let barsHtml = `<line id="svg-hover-guide" x1="0" y1="${padTop}" x2="0" y2="${padTop + plotH}" class="chart-hover-guide" visibility="hidden" />`;
        let hitZonesHtml = '';
        const barW = isMobile ? Math.min(20, stepW * 0.62) : Math.min(34, stepW * 0.54);

        for (let m = 0; m < 12; m++) {
            const cx = xCoords[m];
            const delta = ecarts[m];

            if (delta !== null) {
                const yVal = yCoord(delta);
                const rectY = delta >= 0 ? yVal : yZero;
                const rectH = Math.max(2, Math.abs(yZero - yVal));
                const classeBar = delta >= 0 ? 'chart-bar-item chart-bar-pos' : 'chart-bar-item chart-bar-neg';
                const labelY = delta >= 0 ? rectY - 5 : rectY + rectH + (isMobile ? 10 : 13);
                const signe = delta >= 0 ? '+' : '';

                barsHtml += `
                    <rect x="${(cx - barW / 2).toFixed(1)}" y="${rectY.toFixed(1)}" width="${barW.toFixed(1)}" height="${rectH.toFixed(1)}" rx="4" class="${classeBar}" data-month="${m}" />
                    <text x="${cx.toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" class="chart-bar-label">${signe}${formaterLabelBarre(delta)}</text>
                `;
            } else if (!estAnneeComplete && m === moisActifIdx) {
                barsHtml += `
                    <rect x="${(cx - barW / 2).toFixed(1)}" y="${(yZero - 4).toFixed(1)}" width="${barW.toFixed(1)}" height="8" rx="3" class="chart-bar-item chart-bar-ongoing" data-month="${m}" />
                `;
            }

            barsHtml += `<text x="${cx.toFixed(1)}" y="${height - (isMobile ? 10 : 14)}" text-anchor="middle" class="chart-month-label" data-month="${m}">${labelsMois[m]}</text>`;

            const zoneX = padLeft + stepW * m;
            const ariaVal = delta !== null
                ? `${delta >= 0 ? '+' : ''}${formatNumFr(delta)} TWh`
                : (!estAnneeComplete && m === moisActifIdx ? 'Mois en cours non clos' : 'Mois à venir');
            hitZonesHtml += `
                <rect
                    x="${zoneX.toFixed(1)}"
                    y="${padTop}"
                    width="${stepW.toFixed(1)}"
                    height="${plotH}"
                    class="chart-hit-zone"
                    data-month="${m}"
                    tabindex="0"
                    role="button"
                    aria-label="${MOIS_LONGS[m]} : écart ${ariaVal}"
                />
            `;
        }

        wrapper.innerHTML = `
            <svg viewBox="0 0 ${width} ${height}" class="stats-svg${isMobile ? ' is-mobile' : ''}" role="img" aria-label="Écarts mensuels de production entre ${anneeAnalysee} et ${refCompact}">
                ${gridLinesHtml}
                ${barsHtml}
                ${hitZonesHtml}
            </svg>
        `;

        const serieBandeauN = serieMensuelleN.map((v, i) => (i <= moisActifIdx ? v : null));
        const serieBandeauRef = serieMensuelleRef.slice(0, 12);
        const moisCibleDefaut = (estAnneeComplete || dernierMoisRevoluIdx < 0)
            ? moisActifIdx
            : dernierMoisRevoluIdx;

        contexteGraphique = {
            xCoords,
            serieBandeauN,
            serieBandeauRef,
            infosTemp,
            moisCibleDefaut
        };
    }

    function dessinerGraphiqueSVG(serieMensuelleN, serieMensuelleRef, infosTemp) {
        mettreAJourLegende();

        if (modeGraphique === 'ecarts') {
            dessinerGraphiqueEcarts(serieMensuelleN, serieMensuelleRef, infosTemp);
        } else {
            dessinerGraphiqueCourbes(serieMensuelleN, serieMensuelleRef, infosTemp);
        }

        const wrapper = document.getElementById('chart-svg-wrapper');
        if (!wrapper || !contexteGraphique) return;

        wrapper.querySelectorAll('.chart-hit-zone').forEach((zone) => {
            const m = Number(zone.getAttribute('data-month'));
            zone.addEventListener('mouseenter', () => activerSurvolMois(m));
            zone.addEventListener('focus', () => activerSurvolMois(m));
            zone.addEventListener('click', () => activerSurvolMois(m));
        });

        wrapper.querySelector('svg')?.addEventListener('mouseleave', desactiverSurvolMois);

        mettreAJourBandeauSurvol(
            contexteGraphique.moisCibleDefaut,
            contexteGraphique.serieBandeauN,
            contexteGraphique.serieBandeauRef,
            contexteGraphique.infosTemp
        );

        appliquerZoomGraphique();
    }

    function remplirTableauMensuel(serieN, serieRef, infosTemp) {
        const tableEl = document.getElementById('stats-table');
        const tbody = document.getElementById('stats-table-body');
        const tfoot = document.getElementById('stats-table-foot');
        if (!tbody || !tfoot) return;

        const refCompact = libelleReference(true);
        if (tableEl) {
            tableEl.style.setProperty('--label-2', JSON.stringify(`${refCompact} (TWh)`));
            tableEl.style.setProperty('--label-3', JSON.stringify(`${anneeAnalysee} (TWh)`));
            tableEl.style.setProperty('--label-4', '"Écart (TWh)"');
            tableEl.style.setProperty('--label-5', '"Évolution (%)"');
        }

        const { moisActifIdx, dernierMoisRevoluIdx, estAnneeComplete, joursDansMoisEnCours } = infosTemp;
        const estJanvierEnCours = !estAnneeComplete && dernierMoisRevoluIdx < 0;
        let htmlLignes = '';
        let totalNRevolu = 0;
        let totalRefComparable = 0;
        let totalRefComplet = 0;
        let totalNTotal = 0;

        for (let m = 0; m < 12; m++) {
            const valRef = serieRef[m] || 0;
            totalRefComplet += valRef;

            const estFutur = m > moisActifIdx;
            const estEnCoursPartiel = (!estAnneeComplete && m === moisActifIdx);
            const estRevolu = (m <= dernierMoisRevoluIdx);

            if (estFutur) {
                htmlLignes += `
                    <tr class="row-future" data-month="${m}">
                        <th scope="row"><span class="month-name">${MOIS_LONGS[m]}</span></th>
                        <td class="num-col">${formatNumFr(valRef)}</td>
                        <td class="num-col text-muted-italic">À venir</td>
                        <td class="num-col text-muted-italic">—</td>
                        <td class="num-col text-muted-italic">—</td>
                    </tr>
                `;
            } else if (estEnCoursPartiel) {
                const valN = serieN[m] || 0;
                totalNTotal += valN;

                htmlLignes += `
                    <tr class="row-ongoing" data-month="${m}">
                        <th scope="row"><span class="month-name">${MOIS_LONGS[m]}</span> <span class="badge-ongoing">En cours (${joursDansMoisEnCours} j)</span></th>
                        <td class="num-col">${formatNumFr(valRef)}</td>
                        <td class="num-col font-strong">${formatNumFr(valN)}</td>
                        <td class="num-col text-muted-italic">Mois non clos</td>
                        <td class="num-col"><span class="evol-pill evol-neutral">En cours</span></td>
                    </tr>
                `;
            } else {
                const valN = serieN[m] || 0;
                totalNTotal += valN;
                if (estRevolu) {
                    totalNRevolu += valN;
                    totalRefComparable += valRef;
                }

                const evol = formaterEvolution(valN, valRef);
                htmlLignes += `
                    <tr data-month="${m}">
                        <th scope="row"><span class="month-name">${MOIS_LONGS[m]}</span></th>
                        <td class="num-col">${formatNumFr(valRef)}</td>
                        <td class="num-col font-strong">${formatNumFr(valN)}</td>
                        <td class="num-col ${evol.classe}-text">${evol.texteDiff}</td>
                        <td class="num-col"><span class="evol-pill ${evol.classe}">${evol.textePct}</span></td>
                    </tr>
                `;
            }
        }

        tbody.innerHTML = htmlLignes;

        tbody.querySelectorAll('tr[data-month]').forEach((tr) => {
            const m = Number(tr.getAttribute('data-month'));
            tr.addEventListener('mouseenter', () => activerSurvolMois(m));
            tr.addEventListener('mouseleave', desactiverSurvolMois);
        });

        let htmlFoot = '';
        if (estJanvierEnCours) {
            htmlFoot = `
                <tr class="tfoot-row">
                    <th scope="row">Janvier ${anneeAnalysee} en cours (${joursDansMoisEnCours} j)</th>
                    <td class="num-col">${formatNumFr(serieRef[0] || 0)}</td>
                    <td class="num-col font-strong">${formatNumFr(serieN[0] || 0)}</td>
                    <td class="num-col text-muted-italic">Mois non clos</td>
                    <td class="num-col"><span class="evol-pill evol-neutral">En cours</span></td>
                </tr>
                <tr class="tfoot-row-secondary">
                    <th scope="row">Référence annuelle complète ${refCompact} (12 mois)</th>
                    <td class="num-col">${formatNumFr(totalRefComplet)}</td>
                    <td class="num-col text-muted-italic">—</td>
                    <td class="num-col text-muted-italic" colspan="2">Année ${anneeAnalysee} en démarrage</td>
                </tr>
            `;
        } else {
            const labelCumulRevolu = estAnneeComplete
                ? 'Total annuel complet (12 mois)'
                : `Total cumulé (Mois révolus : Janv. – ${MOIS_COURTS[dernierMoisRevoluIdx]})`;

            const evolTotal = formaterEvolution(totalNRevolu, totalRefComparable);
            htmlFoot = `
                <tr class="tfoot-row">
                    <th scope="row">${labelCumulRevolu}</th>
                    <td class="num-col">${formatNumFr(totalRefComparable)}</td>
                    <td class="num-col font-strong">${formatNumFr(totalNRevolu)}</td>
                    <td class="num-col ${evolTotal.classe}-text">${evolTotal.texteDiff}</td>
                    <td class="num-col"><span class="evol-pill ${evolTotal.classe}">${evolTotal.textePct}</span></td>
                </tr>
            `;

            if (!estAnneeComplete && moisActifIdx > dernierMoisRevoluIdx) {
                htmlFoot += `
                    <tr class="tfoot-row-secondary">
                        <th scope="row">Total provisoire ${anneeAnalysee} (avec mois en cours)</th>
                        <td class="num-col">${formatNumFr(totalRefComplet)}</td>
                        <td class="num-col font-mono font-strong">${formatNumFr(totalNTotal)}</td>
                        <td class="num-col text-muted-italic" colspan="2">Inclut ${MOIS_LONGS[moisActifIdx]} non clos</td>
                    </tr>
                `;
            } else {
                htmlFoot += `
                    <tr class="tfoot-row-secondary">
                        <th scope="row">Total annuel complet ${refCompact} (12 mois)</th>
                        <td class="num-col">${formatNumFr(totalRefComplet)}</td>
                        <td class="num-col font-strong">${formatNumFr(totalNTotal)}</td>
                        <td class="num-col text-muted-italic" colspan="2">12 mois complets comparés</td>
                    </tr>
                `;
            }
        }

        tfoot.innerHTML = htmlFoot;
    }

    function remplirClassementCentrales(data, infosTemp) {
        const gridEl = document.getElementById('ranking-grid');
        if (!gridEl) return;

        const { tousNoms, nomsActifs } = collecterNomsCentrales(data);
        const { dernierMoisRevoluIdx, estAnneeComplete } = infosTemp;
        const estJanvierEnCours = !estAnneeComplete && dernierMoisRevoluIdx < 0;
        const limite = estJanvierEnCours ? 0 : (estAnneeComplete ? 11 : dernierMoisRevoluIdx);

        const items = tousNoms
            .map((nom) => {
                const sN = extraireSeriesMensuelles(data, String(anneeAnalysee), nom);
                const sRef = extraireSeriesMensuelles(data, anneeReference, nom);
                let cumulN = 0;
                let cumulRef = 0;
                for (let m = 0; m <= limite; m++) {
                    cumulN += (sN[m] || 0);
                    cumulRef += (sRef[m] || 0);
                }
                const evol = formaterEvolution(cumulN, cumulRef);
                return { nom, cumulN, cumulRef, evol };
            })
            .filter((item) => nomsActifs.has(item.nom) || item.cumulN > 0 || item.cumulRef > 0);

        items.sort((a, b) => {
            if (!estJanvierEnCours && modeTriClassement === 'evol') {
                if (b.evol.pctNum !== a.evol.pctNum) {
                    return b.evol.pctNum - a.evol.pctNum;
                }
            }
            return b.cumulN - a.cumulN;
        });

        gridEl.innerHTML = '';
        items.forEach((item, idx) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ranking-item';
            if (item.nom === centraleChoisie) {
                btn.classList.add('is-selected');
            }

            const left = document.createElement('span');
            left.className = 'ranking-left';

            const pos = document.createElement('span');
            pos.className = 'ranking-pos';
            pos.textContent = `#${idx + 1}`;

            const nom = document.createElement('span');
            nom.className = 'ranking-name';
            nom.textContent = item.nom;

            left.appendChild(pos);
            left.appendChild(nom);

            const right = document.createElement('span');
            right.className = 'ranking-right';

            const twh = document.createElement('span');
            twh.className = 'ranking-twh';
            twh.textContent = `${formatNumFr(item.cumulN)} TWh`;

            const pill = document.createElement('span');
            if (estJanvierEnCours) {
                pill.className = 'evol-pill evol-neutral';
                pill.textContent = 'En cours';
            } else {
                pill.className = `evol-pill ${item.evol.classe}`;
                pill.textContent = item.evol.textePct;
            }

            right.appendChild(twh);
            right.appendChild(pill);

            btn.appendChild(left);
            btn.appendChild(right);

            btn.addEventListener('click', () => {
                centraleChoisie = item.nom;
                const selectCentrale = document.getElementById('select-centrale');
                if (selectCentrale) selectCentrale.value = item.nom;
                mettreAJourAffichagePerimetre();
                synchroniserUrlStats();
                rafraichirVueStatistiques();
                document.querySelector('.stats-filter-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            });

            gridEl.appendChild(btn);
        });
    }

    function slugPerimetre() {
        return centraleChoisie
            ? centraleChoisie.toLowerCase().replace(/[^a-z0-9]+/g, '-')
            : 'france-entiere';
    }

    function slugReference() {
        return anneeReference === 'avg' ? 'moyenne' : String(anneeReference);
    }

    function declencherTelechargement(blob, nomFichier) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = nomFichier;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function exporterCsv() {
        if (!donneesGlobales) return;

        const infosTemp = obtenirInfosTemporelles(donneesGlobales, anneeAnalysee);
        const estJanvierEnCours = !infosTemp.estAnneeComplete && infosTemp.dernierMoisRevoluIdx < 0;
        const serieN = extraireSeriesMensuelles(donneesGlobales, String(anneeAnalysee), centraleChoisie);
        const serieRef = extraireSeriesMensuelles(donneesGlobales, anneeReference, centraleChoisie);
        const refCompact = libelleReference(true);

        const lignes = [
            ['Mois', `${refCompact} (TWh)`, `${anneeAnalysee} (TWh)`, 'Ecart (TWh)', 'Evolution (%)', 'Statut'].join(';')
        ];

        let totalN = 0;
        let totalRef = 0;

        for (let m = 0; m < 12; m++) {
            const valRef = serieRef[m] || 0;
            const estFutur = m > infosTemp.moisActifIdx;
            const estPartiel = (!infosTemp.estAnneeComplete && m === infosTemp.moisActifIdx);

            if (estFutur) {
                lignes.push([MOIS_LONGS[m], formatNumFr(valRef), '', '', '', 'A venir'].join(';'));
            } else if (estPartiel) {
                lignes.push([MOIS_LONGS[m], formatNumFr(valRef), formatNumFr(serieN[m] || 0), '', '', `En cours (${infosTemp.joursDansMoisEnCours} j)`].join(';'));
            } else {
                const valN = serieN[m] || 0;
                totalN += valN;
                totalRef += valRef;
                const evol = formaterEvolution(valN, valRef);
                lignes.push([MOIS_LONGS[m], formatNumFr(valRef), formatNumFr(valN), evol.texteDiff.replace(' TWh', ''), evol.textePct, 'Clos'].join(';'));
            }
        }

        if (!estJanvierEnCours) {
            const evolTot = formaterEvolution(totalN, totalRef);
            lignes.push(['Total mois revolus', formatNumFr(totalRef), formatNumFr(totalN), evolTot.texteDiff.replace(' TWh', ''), evolTot.textePct, 'Comparaison periode'].join(';'));
        }

        const contenu = `\uFEFF${lignes.join('\n')}`;
        const blob = new Blob([contenu], { type: 'text/csv;charset=utf-8;' });
        declencherTelechargement(blob, `production-nucleaire-${slugPerimetre()}-${anneeAnalysee}-vs-${slugReference()}.csv`);
    }

    function exporterSvg() {
        const svgOriginal = document.querySelector('#chart-svg-wrapper svg');
        if (!svgOriginal) return;

        const clone = svgOriginal.cloneNode(true);
        clone.style.width = '';
        const styles = getComputedStyle(document.documentElement);

        const bg = '#FFFFFF';
        const border = styles.getPropertyValue('--border').trim() || '#E5E7EB';
        const textLight = styles.getPropertyValue('--text-light').trim() || '#6B7280';
        const textMain = styles.getPropertyValue('--text-main').trim() || '#1F2937';
        const blue = styles.getPropertyValue('--edf-blue').trim() || '#001A70';
        const midBlue = styles.getPropertyValue('--edf-mid-blue').trim() || '#005BBB';
        const prev = styles.getPropertyValue('--chart-prev').trim() || '#94A3B8';
        const orange = styles.getPropertyValue('--edf-orange').trim() || '#FE5800';
        const green = styles.getPropertyValue('--env-green').trim() || '#15803d';
        const red = styles.getPropertyValue('--safety-red').trim() || '#DC2626';

        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

        const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        bgRect.setAttribute('width', '100%');
        bgRect.setAttribute('height', '100%');
        bgRect.setAttribute('fill', bg);
        clone.insertBefore(bgRect, clone.firstChild);

        const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
        styleEl.textContent = `
            text { font-family: -apple-system, BlinkMacSystemFont, sans-serif; }
            .chart-grid-line { stroke: ${border}; stroke-width: 1; stroke-dasharray: 3 3; }
            .chart-zero-line { stroke: ${textLight}; stroke-width: 1.5; }
            .chart-axis-label { fill: ${textLight}; font-size: 11px; font-weight: 600; }
            .chart-month-label { fill: ${textLight}; font-size: 12px; font-weight: 700; }
            .chart-month-label.is-active { fill: ${blue}; font-weight: 800; }
            .chart-path-prev { stroke: ${prev}; stroke-width: 2.5; stroke-dasharray: 6 5; stroke-linecap: round; stroke-linejoin: round; }
            .chart-path-current { stroke: ${midBlue}; stroke-width: 3.5; stroke-linecap: round; stroke-linejoin: round; }
            .chart-path-ongoing-dash { stroke: ${orange}; stroke-width: 2.5; stroke-dasharray: 4 4; stroke-linecap: round; }
            .chart-dot-prev { fill: ${bg}; stroke: ${prev}; stroke-width: 2.2; }
            .chart-dot-current { fill: ${midBlue}; stroke: ${bg}; stroke-width: 2.2; }
            .chart-dot-current.is-ongoing { fill: ${orange}; stroke: ${bg}; stroke-width: 2.5; }
            .chart-bar-pos { fill: ${green}; }
            .chart-bar-neg { fill: ${red}; }
            .chart-bar-ongoing { fill: ${orange}; opacity: 0.5; }
            .chart-bar-label { fill: ${textMain}; font-size: 10.5px; font-weight: 700; }
            .chart-hit-zone { fill: transparent; }
        `;
        clone.insertBefore(styleEl, bgRect.nextSibling);

        const xml = new XMLSerializer().serializeToString(clone);
        const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
        declencherTelechargement(blob, `courbe-nucleaire-${slugPerimetre()}-${anneeAnalysee}-vs-${slugReference()}.svg`);
    }

    function rafraichirVueStatistiques() {
        if (!donneesGlobales) return;

        const infosTemp = obtenirInfosTemporelles(donneesGlobales, anneeAnalysee);
        const serieMensuelleN = extraireSeriesMensuelles(donneesGlobales, String(anneeAnalysee), centraleChoisie);
        const serieMensuelleRef = extraireSeriesMensuelles(donneesGlobales, anneeReference, centraleChoisie);

        mettreAJourKPIs(serieMensuelleN, serieMensuelleRef, infosTemp);
        dessinerGraphiqueSVG(serieMensuelleN, serieMensuelleRef, infosTemp);
        remplirTableauMensuel(serieMensuelleN, serieMensuelleRef, infosTemp);
        remplirClassementCentrales(donneesGlobales, infosTemp);
    }

    function chargerStatistiques() {
        return fetch(`data_nucleaire_france.json?t=${Date.now()}`)
            .then((response) => {
                if (!response.ok) throw new Error('Fichier JSON introuvable');
                return response.json();
            })
            .then((data) => {
                donneesGlobales = data;
                anneeEnCoursDonnees = data.annee_en_cours
                    || (data.horodatage_fin_recherche ? new Date(data.horodatage_fin_recherche).getFullYear() : new Date().getFullYear());

                if (!selecteursInitialises) {
                    anneeAnalysee = anneeEnCoursDonnees;
                    anneeReference = data.annee_precedente || (anneeEnCoursDonnees - 1);
                }

                afficherDateMaj(
                    document.getElementById('date-maj'),
                    data.derniere_mise_a_jour,
                    data.horodatage_fin_recherche
                );

                initialiserSelecteurs(data);
                rafraichirVueStatistiques();
            })
            .catch((err) => {
                console.error('Erreur de chargement des statistiques:', err);
                const majEl = document.getElementById('date-maj');
                if (majEl) {
                    majEl.textContent = 'Signal perdu avec le serveur';
                    majEl.classList.add('is-error');
                }
            });
    }

    initialiserBoutonActualiser(chargerStatistiques);
    chargerStatistiques();
    setInterval(chargerStatistiques, 7200000);
})();
