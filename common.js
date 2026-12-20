(() => {
    const formatInt = new Intl.NumberFormat('fr-FR', {
        maximumFractionDigits: 0
    }).format;

    const formatFr1 = new Intl.NumberFormat('fr-FR', {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1
    }).format;

    const formatFr2 = new Intl.NumberFormat('fr-FR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format;

    function initialiserModaleLegale() {
        const legalDialog = document.getElementById('legal-modal');
        const openBtn = document.getElementById('open-legal-modal');
        if (!legalDialog || !openBtn) return;

        // Fallback 100 % local si Invoker Commands (commandfor / command) n'est pas supporté
        if (!Object.hasOwn(HTMLButtonElement.prototype, 'commandForElement')) {
            openBtn.addEventListener('click', () => {
                legalDialog.showModal();
            });
        }

        // Fallback light-dismiss si closedby="any" n'est pas supporté
        if (!Object.hasOwn(HTMLDialogElement.prototype, 'closedBy')) {
            legalDialog.addEventListener('click', (event) => {
                if (event.target !== legalDialog) return;
                const rect = legalDialog.getBoundingClientRect();
                const estContenu = (
                    rect.top <= event.clientY &&
                    event.clientY <= rect.top + rect.height &&
                    rect.left <= event.clientX &&
                    event.clientX <= rect.left + rect.width
                );
                if (!estContenu) {
                    legalDialog.close();
                }
            });
        }
    }

    function formaterAgeRelatif(diffMinutes) {
        if (diffMinutes < 60) {
            const min = Math.max(1, Math.round(diffMinutes));
            return `il y a ${min} min`;
        }
        const diffHeures = diffMinutes / 60;
        if (diffHeures < 24) {
            const h = Math.floor(diffHeures);
            const m = Math.round(diffMinutes - h * 60);
            if (m >= 10 && m < 60 && h < 6) {
                return `il y a ${h} h ${m}`;
            }
            return `il y a ${Math.round(diffHeures)} h`;
        }
        const diffJours = Math.floor(diffHeures / 24);
        return `il y a ${diffJours} j`;
    }

    function afficherDateMaj(el, dateMajStr, horodatageIso) {
        if (!el) return;
        el.innerHTML = '';
        el.classList.remove('is-error');

        let estFrais = true;
        let infoAge = 'Données récentes';
        if (horodatageIso) {
            const dt = new Date(horodatageIso);
            if (!Number.isNaN(dt.getTime())) {
                const diffMinutes = Math.max(0, (Date.now() - dt.getTime()) / 60000);
                estFrais = diffMinutes < 360; // Seuil de 6 h adapté au rythme des mises à jour RTE
                infoAge = `Dernier relevé ${formaterAgeRelatif(diffMinutes)}`;
            }
        }

        const dot = document.createElement('span');
        dot.className = `freshness-dot ${estFrais ? 'freshness-ok' : 'freshness-stale'}`;
        dot.setAttribute('aria-hidden', 'true');

        const texte = document.createElement('span');
        texte.textContent = `Actualisé le : ${dateMajStr || 'Inconnu'}`;

        el.title = infoAge;
        el.appendChild(dot);
        el.appendChild(texte);
    }

    function initialiserBoutonActualiser(callback) {
        const btn = document.getElementById('btn-refresh-data');
        if (!btn || typeof callback !== 'function') return;

        let verrou = false;
        btn.addEventListener('click', () => {
            if (verrou) return;
            verrou = true;
            btn.classList.add('is-spinning');
            btn.disabled = true;

            Promise.resolve()
                .then(() => callback())
                .finally(() => {
                    setTimeout(() => {
                        btn.classList.remove('is-spinning');
                        btn.disabled = false;
                        verrou = false;
                    }, 600);
                });
        });
    }

    function creerUrl(cheminBase, paramsMap) {
        const params = new URLSearchParams();
        if (paramsMap) {
            Object.entries(paramsMap).forEach(([k, v]) => {
                if (v !== undefined && v !== null && String(v) !== '') {
                    params.set(k, String(v));
                }
            });
        }
        const query = params.toString();
        return query ? `${cheminBase}?${query}` : cheminBase;
    }

    window.ProdCommon = {
        formatInt,
        formatFr1,
        formatFr2,
        afficherDateMaj,
        initialiserBoutonActualiser,
        creerUrl
    };

    initialiserModaleLegale();
})();
