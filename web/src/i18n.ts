const en = {
  flights: 'Flights', statistics: 'Statistics', phones: 'Phones', settings: 'Settings', trash: 'Trash',
  loading: 'Loading', retry: 'Try again', cancel: 'Cancel', save: 'Save', saved: 'Saved', close: 'Close', remove: 'Remove', copy: 'Copy', copied: 'Copied', back: 'Back',
  // Sign-in
  signIn: 'Sign in', signOut: 'Sign out', email: 'Email', password: 'Password', signInWith: 'Continue with {label}', singleSignOn: 'single sign-on', orPassword: 'or with a password',
  signInTitle: 'Your flights, at home', signedOut: 'Sign in to continue.',
  setupTitle: 'Set up your instance', setupBody: 'Create the administrator account. The setup code is in the server log.',
  setupCode: 'Setup code', yourName: 'Your name', publicUrl: 'Address of this instance', publicUrlHint: 'What people type to come here. Use HTTPS if it can be reached from the internet.',
  passwordHint: 'At least 10 characters.', createAccount: 'Create the account',
  connectTitle: 'Connect {device}?', connectBody: 'This phone will be able to save and read the flights of {email}. You can disconnect it at any time from Phones.',
  connectAllow: 'Connect this phone', connectDeny: 'Not now', connectDone: 'Phone connected', connectDoneBody: 'If Planar does not open by itself, use this link.', openPlanar: 'Open Planar',
  connectInvalid: 'This connection link is not valid', connectInvalidBody: 'Start again from the Planar app: Settings, Planar instance.', thisPhone: 'this phone',
  // Logbook
  search: 'City, airport, airline, flight number', upcoming: 'Upcoming', noMatch: 'No flight matches this search.', clearSearch: 'Clear the search',
  emptyTitle: 'Bring your flights home', emptyBody: 'Connect the Planar app and every flight you add or record is saved here.', connectPhone: 'Connect a phone', importFile: 'Import flights',
  recordedTrack: 'Recorded track', to: '{from} to {to}', recorded: 'Recorded in flight', flightCount: { one: '{n} flight', other: '{n} flights' }, jumpToYear: 'Jump to a year',
  notFound: 'This flight is not here', notFoundBody: 'It may have been erased, or belong to another account.', allFlights: 'All flights',
  distance: 'Distance', duration: 'Duration', maxAltitude: 'Highest altitude', maxSpeed: 'Top speed', airline: 'Airline', aircraft: 'Aircraft', seat: 'Seat', estimated: 'estimated',
  altitude: 'Altitude', speed: 'Ground speed', play: 'Play the flight', pause: 'Pause', downloadTrack: 'Download the track', moveToTrash: 'Move to trash', trashed: 'Moved to trash', undo: 'Undo',
  trackError: 'The recorded track could not be loaded.', trackOnlyPlanned: 'No track was recorded for this flight. The line is the shortest route.', position: 'Position in the flight',
  zoomIn: 'Zoom in', zoomOut: 'Zoom out', wholeGlobe: 'Show everything', mapLabel: 'Map of your flights. Use the arrow keys to turn it, plus and minus to zoom.',
  // Statistics
  statsEmpty: 'Statistics appear with your first past flight.', allTime: 'All time', inTheAir: 'In the air', aroundEarth: '{n} times around the Earth', toTheMoon: '{n}% of the way to the Moon',
  countries: 'Countries', airports: 'Airports', airlines: 'Airlines', aircraftTypes: 'Aircraft', routes: 'Routes', flightsPerYear: 'Flights per year', flightsPerMonth: 'Flights per month',
  longest: 'Longest flight', shortest: 'Shortest flight', visited: 'Countries where you landed or took off', estimatedNote: { one: 'The duration of {n} flight is estimated from its distance.', other: 'The duration of {n} flights is estimated from their distance.' },
  // Phones
  phonesIntro: 'Each phone has its own access. Disconnecting one does not erase its flights.', noPhones: 'No phone is connected yet', howToConnect: 'In the Planar app, open Settings, then Planar instance, and enter this address:',
  lastBackup: 'Last backup {when}', neverBackedUp: 'No backup yet', connectedOn: 'Connected {when}', disconnect: 'Disconnect', disconnectTitle: 'Disconnect {name}?', disconnectBody: 'It will stop saving flights here until you connect it again. Flights already saved stay.',
  tokenTitle: 'Connect with a token', tokenBody: 'For a phone that cannot sign in through the browser. Create a token and paste it in the app.', tokenName: 'Name of the phone', createToken: 'Create a token',
  tokenOnce: 'Copy this token now. It will not be shown again.', restoreTitle: 'Get your flights back on a phone', restoreBody: 'Connect the phone, then choose Restore my data in the app. Nothing on the phone is overwritten.',
  // Trash
  trashIntro: { one: 'Flights stay here for {n} day, then they are erased.', other: 'Flights stay here for {n} days, then they are erased.' }, trashEmpty: 'The trash is empty.', putBack: 'Put back', eraseNow: 'Erase', eraseAll: 'Empty the trash',
  eraseTitle: { one: 'Erase {n} flight for good?', other: 'Erase {n} flights for good?' }, eraseBody: 'This cannot be undone here. A phone that still has them keeps them.',
  // Settings
  account: 'Account', general: 'General', signInSettings: 'Sign-in', flightData: 'Flight data', backup: 'Backup', people: 'People', activity: 'Activity',
  name: 'Name', changePassword: 'Change password', setPassword: 'Set a password', currentPassword: 'Current password', newPassword: 'New password', passwordChanged: 'Password changed. Other browsers were signed out. Phones stay connected: check them in Phones.',
  ssoLinked: 'Your account opens with single sign-on.', ssoNotLinked: 'Link your account to sign in without a password.', link: 'Link', unlink: 'Unlink', linked: 'Single sign-on linked',
  browsers: 'Signed-in browsers', thisBrowser: 'This browser', lastSeen: 'Last used {when}', yourData: 'Your data', used: '{used} used', usedOf: '{used} used of {total}',
  exportData: 'Download all my data', exportHint: 'One file with every flight and track. Planar can read it back.', importHint: 'Reads files from Planar, Flighty, AirTrail, myFlightradar24, OpenFlights and App in the Air. Adds what is missing. Nothing already here is replaced.', importDone: '{flights} flights and {tracks} tracks added.', importSkipped: '{skipped} skipped: already here, cancelled, or unknown date or airport.', importing: 'Importing',
  https: 'Address and HTTPS', httpsMode: 'Who takes care of HTTPS?', httpsOff: 'A reverse proxy in front of Planar', httpsAutomatic: 'Planar, with an automatic certificate', httpsOwn: 'Planar, with my own certificate',
  httpsOffNote: 'Caddy, Traefik, nginx, a Cloudflare tunnel or your NAS handles the certificate. There is nothing else to set here.', httpsBefore: 'Before you save',
  httpsNeedsDomain: 'The domain name leads to this server.', httpsNeedsHttp: 'Port 80 of your address leads to port 3000 of Planar. Let’s Encrypt checks the domain there.', httpsNeedsPort: 'Port 443 of your address leads to port {port} of Planar.',
  httpsTerms: 'Certificates are free and renew on their own. By saving, you accept the terms of Let’s Encrypt:', certificate: 'Certificate', certificateHint: 'PEM format, with the intermediate certificates after yours. Phones and browsers warn about a certificate they do not trust.',
  privateKey: 'Private key', privateKeyHint: 'PEM format, without a password. It is stored encrypted and never shown again.', privateKeyPlain: 'This page is open without HTTPS, so the key will cross your network in the clear. Do this from a network you trust.', chooseFile: 'Choose a file',
  httpsState: 'State', httpsBusy: 'Asking for the certificate. This takes up to a minute.', httpsWorks: 'HTTPS works: you are using it now.', httpsReady: 'The certificate is in place. Open the address to check that it can be reached.', httpsOpen: 'Open {address}', httpsRetryAt: 'Next automatic attempt: {when}',
  certificateFor: 'Made for', certificateBy: 'Issued by', certificateUntil: 'Valid until', httpsRedirect: 'Always use HTTPS', httpsRedirectHint: 'Whoever arrives without HTTPS is sent to this address.', httpsRedirectLater: 'Open this page at its https address to turn this on. That way nobody is sent to an address that does not open.',
  httpsErrors: {
    https_domain_unreachable: 'Let’s Encrypt cannot reach this server on port 80. Check the port forwarding and the firewall.', https_domain_dns: 'The domain name does not lead anywhere yet. Check its DNS records.', https_domain_elsewhere: 'Another server answers at this domain name. Check where it leads.',
    https_ca_unreachable: 'The certificate authority does not answer. Check that this server can reach the internet.', https_rate_limited: 'Too many certificates were requested for this domain. Wait before you try again.', https_refused: 'The certificate authority refused the request.',
    https_port_unavailable: 'The HTTPS port of this server is already in use.', https_certificate_invalid: 'The saved certificate cannot be used.', https_certificate_expired: 'The certificate has expired. Browsers and phones refuse it: replace it.', https_certificate_elsewhere: 'The certificate was made for another address. Browsers and phones refuse it.', https_failed: 'HTTPS could not start. The server log has the reason.',
  } as Record<string, string>,
  language: 'Language', instanceName: 'Name of the instance', version: 'Version', database: 'Database', snapshots: 'Daily copies',
  passwordLogin: 'Sign-in with a password', oidc: 'Single sign-on (OpenID Connect)', oidcEnabled: 'Use single sign-on', issuer: 'Issuer address', issuerHint: 'Address of your provider, such as Authentik, Authelia, Keycloak or Pocket ID.',
  clientId: 'Client ID', clientSecret: 'Client secret', secretSaved: 'Saved. Type to replace it.', redirectUri: 'Redirect address to allow at the provider', tokenAuth: 'How the secret is sent', tokenAuthBasic: 'In the header (basic)', tokenAuthPost: 'In the body (post)',
  scopes: 'Scopes', buttonLabel: 'Name on the button', buttonLabelHint: 'For example Authentik.', autoCreate: 'Create accounts automatically', autoCreateHint: 'Anyone your provider lets in gets an account here. Leave off with a public provider such as Google.',
  groupsClaim: 'Groups claim', allowedGroups: 'Allowed groups', allowedGroupsHint: 'Separated by commas. Empty allows everyone.', adminGroup: 'Administrator group', adminGroupHint: 'Its members administer Planar. Empty: choose administrators in People.',
  testConnection: 'Test the connection', testOk: 'The provider answered correctly.', advanced: 'Advanced',
  provider: 'Flight data', providerIntro: 'The keys saved here serve everyone connected to this instance. Check that your plan with each provider allows it.', providerSelect: 'Main source', statusFallback: 'Use the other sources as backup', statusFallbackHint: 'When the main source does not know a flight, has reached its limit or does not answer, the others with a saved key are asked in turn. Each status comes from a single source, named in the app.', providerProblems: { auth: '{name} refused its key.', quota: '{name} has reached its limit. It will be asked again later.' }, flightAwareLicenseHint: 'Gives scheduled times up to a year ahead, then status, delays and gates from two days before departure. The Personal plan is licensed to one individual: to share this instance, take a plan that allows it.', airlabsHint: 'Only finds a flight around the day it leaves. The free plan gives scheduled times, without status, delays, gates or notifications.', apiKey: 'API key', gateway: 'Where the key comes from', monthlyCalls: 'Requests per month for the instance', dailyCalls: 'Requests per day and per person', zeroNoLimit: '0 means no limit.',
  callsUsed: '{today} requests today, {month} this month', checks: { running: 'Flight checks are running', paused: 'Flight checks are paused: the limit was reached', rejected: 'Flight checks have stopped: the key was refused' }, watchedFlights: { one: '{n} flight watched', other: '{n} flights watched' }, testKey: 'Test the key', testKeyHint: 'Uses one request.', keyWorks: 'The key works.', notConfigured: 'No key saved yet',
  perDevice: 'Watched flights per phone', perInstance: 'Watched flights on the instance',
  backupOn: 'Phones can save their flights here', quota: 'Space per person, in MB', trashDays: 'Days before the trash is erased', snapshotKeep: 'Daily copies of the database to keep', snapshotHint: 'Kept in the data folder. Copy that folder elsewhere to survive a disk failure.',
  addPerson: 'Add someone', role: 'Role', admin: 'Administrator', member: 'Member', withPassword: 'Give a password', withPasswordHint: 'Without one, the person joins with single sign-on and this same email address.', add: 'Add',
  passwordOnce: 'Password for {email}. It will not be shown again.', disable: 'Disable', enable: 'Enable', disabled: 'Disabled', resetPassword: 'New password', deletePerson: 'Delete', deletePersonTitle: 'Delete {name}?', deletePersonBody: 'Their flights, tracks and phones are erased from this instance. This cannot be undone.', neverSignedIn: 'Never signed in',
  makeAdmin: 'Make administrator', makeMember: 'Make member', you: 'You', lockedBy: 'Set by {variable}', noActivity: 'Nothing yet.', offlineTitle: 'The instance does not answer',
  events: {
    setup: 'Instance set up', login: 'Signed in', login_failed: 'Sign-in refused', oidc_login: 'Signed in with single sign-on', oidc_failed: 'Single sign-on refused', oidc_linked: 'Single sign-on linked', oidc_unlinked: 'Single sign-on unlinked',
    device_connected: 'Phone connected', device_removed: 'Phone disconnected', password_changed: 'Password changed', password_reset: 'Password reset', settings_changed: 'Settings changed', user_created: 'Account created', user_changed: 'Account changed', user_deleted: 'Account deleted', certificate_requested: 'Certificate requested',
  } as Record<string, string>,
  errors: {
    offline: 'The instance cannot be reached. Check your connection.', wrong_credentials: 'Wrong email or password.', rate_limited: 'Too many attempts. Wait a few minutes.', wrong_setup_code: 'This is not the code in the server log.',
    weak_password: 'Choose a longer password, with at least 10 varied characters.', invalid_email: 'Enter a valid email address.', email_taken: 'This email address already has an account.', wrong_password: 'The current password is wrong.', last_admin: 'Keep at least one active administrator.',
    password_login_disabled: 'Password sign-in is turned off here.', password_required: 'Set a password first.', oidc_no_account: 'No account matches this identity. Ask the administrator to add you.', oidc_link_required: 'An account already uses this email. Sign in with its password, then link single sign-on from Account.',
    oidc_not_allowed: 'Your identity is not in a group allowed here.', oidc_expired: 'This sign-in took too long. Start again.', oidc_denied: 'The provider refused the sign-in.', oidc_failed: 'The provider’s answer could not be verified. The server log has the reason.', oidc_unreachable: 'The provider does not answer at this address.', oidc_disabled: 'Single sign-on is not set up.',
    oidc_already_linked: 'This identity is linked to another account.', oidc_no_email: 'The provider did not send an email address.', account_disabled: 'This account is disabled.', invalid_import: 'Planar cannot read this file. Choose an export from Planar, Flighty, AirTrail, myFlightradar24, OpenFlights or App in the Air.', invalid_backup: 'This file has data Planar cannot read.', quota_exceeded: 'There is not enough space left on this account.', too_large: 'This file is too large.', busy: 'The instance is busy with other transfers. Try again in a moment.', sign_in_busy: 'Too many people are signing in. Try again in a moment.', https_required: 'Use the https address of this instance.',
    provider_auth_failed: 'The configured flight data provider refused this key.', provider_rate_limited: 'The request limit is reached.', provider_not_configured: 'Save a key first.', already_set_up: 'This instance is already set up. Sign in.',
  } as Record<string, string>,
  settingRange: 'Enter a whole number from {min} to {max}.',
  settingErrors: {
    'before your own account': 'First link your own account to single sign-on, in Account.', 'without single sign-on': 'Turn on single sign-on first.', 'must be on while': 'Keep password sign-in on while you change the provider.',
    'must use HTTPS': 'The address must start with https.', 'full address': 'Enter a full address, such as https://planar.example.org.', 'plain web address': 'Enter an address without a user name or parameters.', 'contain a path': 'Enter the address without anything after the name.',
    'not a certificate': 'This is not a certificate in PEM format.', 'not a private key': 'This is not a private key in PEM format.', 'protected by a password': 'This key is protected by a password. Save it without one first.', 'does not belong': 'This key does not belong to the certificate.', 'has expired': 'This certificate has expired.', 'another address': 'This certificate was made for another address.', 'cannot be used by': 'This certificate cannot be used here.', 'public domain': 'An automatic certificate needs a public domain name, not an IP address or a local name.', 'needs a certificate here': 'Turn on a certificate first.', 'from the https address': 'Open this page at its https address first.',
    'include openid': 'Keep openid in the list.', 'is required': 'This is required.', 'characters or fewer': 'This is too long.', 'invalid characters': 'This contains characters that are not allowed.',
  } as Record<string, string>,
  unknownError: 'Something went wrong: {message}',
};

type Dictionary = typeof en;

const fr: Dictionary = {
  flights: 'Vols', statistics: 'Statistiques', phones: 'Téléphones', settings: 'Réglages', trash: 'Corbeille',
  loading: 'Chargement', retry: 'Réessayer', cancel: 'Annuler', save: 'Enregistrer', saved: 'Enregistré', close: 'Fermer', remove: 'Retirer', copy: 'Copier', copied: 'Copié', back: 'Retour',
  signIn: 'Se connecter', signOut: 'Se déconnecter', email: 'E-mail', password: 'Mot de passe', signInWith: 'Continuer avec {label}', singleSignOn: 'l’authentification unique', orPassword: 'ou avec un mot de passe',
  signInTitle: 'Tes vols, chez toi', signedOut: 'Connecte-toi pour continuer.',
  setupTitle: 'Configure ton instance', setupBody: 'Crée le compte administrateur. Le code d’installation est dans le journal du serveur.',
  setupCode: 'Code d’installation', yourName: 'Ton nom', publicUrl: 'Adresse de cette instance', publicUrlHint: 'Celle qu’on tape pour venir ici. Utilise HTTPS si elle est accessible depuis internet.',
  passwordHint: 'Au moins 10 caractères.', createAccount: 'Créer le compte',
  connectTitle: 'Connecter {device} ?', connectBody: 'Ce téléphone pourra sauvegarder et lire les vols de {email}. Tu peux le déconnecter à tout moment dans Téléphones.',
  connectAllow: 'Connecter ce téléphone', connectDeny: 'Pas maintenant', connectDone: 'Téléphone connecté', connectDoneBody: 'Si Planar ne s’ouvre pas tout seul, utilise ce lien.', openPlanar: 'Ouvrir Planar',
  connectInvalid: 'Ce lien de connexion n’est pas valide', connectInvalidBody: 'Recommence depuis l’app Planar : Réglages, Instance Planar.', thisPhone: 'ce téléphone',
  search: 'Ville, aéroport, compagnie, numéro de vol', upcoming: 'À venir', noMatch: 'Aucun vol ne correspond à cette recherche.', clearSearch: 'Effacer la recherche',
  emptyTitle: 'Ramène tes vols chez toi', emptyBody: 'Connecte l’app Planar : chaque vol ajouté ou enregistré est sauvegardé ici.', connectPhone: 'Connecter un téléphone', importFile: 'Importer des vols',
  recordedTrack: 'Tracé enregistré', to: '{from} vers {to}', recorded: 'Enregistré en vol', flightCount: { one: '{n} vol', other: '{n} vols' }, jumpToYear: 'Aller à une année',
  notFound: 'Ce vol n’est pas ici', notFoundBody: 'Il a peut-être été effacé, ou appartient à un autre compte.', allFlights: 'Tous les vols',
  distance: 'Distance', duration: 'Durée', maxAltitude: 'Altitude maximale', maxSpeed: 'Vitesse maximale', airline: 'Compagnie', aircraft: 'Avion', seat: 'Siège', estimated: 'estimée',
  altitude: 'Altitude', speed: 'Vitesse sol', play: 'Rejouer le vol', pause: 'Pause', downloadTrack: 'Télécharger le tracé', moveToTrash: 'Mettre à la corbeille', trashed: 'Mis à la corbeille', undo: 'Annuler',
  trackError: 'Le tracé enregistré n’a pas pu être chargé.', trackOnlyPlanned: 'Aucun tracé n’a été enregistré pour ce vol. La ligne est la route la plus courte.', position: 'Position dans le vol',
  zoomIn: 'Agrandir', zoomOut: 'Réduire', wholeGlobe: 'Tout afficher', mapLabel: 'Carte de tes vols. Les flèches la font tourner, plus et moins zooment.',
  statsEmpty: 'Les statistiques apparaissent avec ton premier vol passé.', allTime: 'Depuis toujours', inTheAir: 'Dans les airs', aroundEarth: '{n} fois le tour de la Terre', toTheMoon: '{n} % du chemin vers la Lune',
  countries: 'Pays', airports: 'Aéroports', airlines: 'Compagnies', aircraftTypes: 'Avions', routes: 'Trajets', flightsPerYear: 'Vols par an', flightsPerMonth: 'Vols par mois',
  longest: 'Vol le plus long', shortest: 'Vol le plus court', visited: 'Pays où tu as atterri ou décollé', estimatedNote: { one: 'La durée de {n} vol est estimée d’après sa distance.', other: 'La durée de {n} vols est estimée d’après leur distance.' },
  phonesIntro: 'Chaque téléphone a son propre accès. En déconnecter un n’efface pas ses vols.', noPhones: 'Aucun téléphone n’est encore connecté', howToConnect: 'Dans l’app Planar, ouvre Réglages, puis Instance Planar, et entre cette adresse :',
  lastBackup: 'Dernière sauvegarde {when}', neverBackedUp: 'Pas encore de sauvegarde', connectedOn: 'Connecté {when}', disconnect: 'Déconnecter', disconnectTitle: 'Déconnecter {name} ?', disconnectBody: 'Il ne sauvegardera plus de vols ici tant que tu ne le reconnectes pas. Les vols déjà sauvegardés restent.',
  tokenTitle: 'Connecter avec un jeton', tokenBody: 'Pour un téléphone qui ne peut pas passer par le navigateur. Crée un jeton et colle-le dans l’app.', tokenName: 'Nom du téléphone', createToken: 'Créer un jeton',
  tokenOnce: 'Copie ce jeton maintenant. Il ne sera plus affiché.', restoreTitle: 'Récupérer tes vols sur un téléphone', restoreBody: 'Connecte le téléphone, puis choisis Récupérer mes données dans l’app. Rien n’est écrasé sur le téléphone.',
  trashIntro: { one: 'Les vols restent ici {n} jour, puis sont effacés.', other: 'Les vols restent ici {n} jours, puis sont effacés.' }, trashEmpty: 'La corbeille est vide.', putBack: 'Remettre', eraseNow: 'Effacer', eraseAll: 'Vider la corbeille',
  eraseTitle: { one: 'Effacer {n} vol pour de bon ?', other: 'Effacer {n} vols pour de bon ?' }, eraseBody: 'C’est définitif ici. Un téléphone qui les a encore les garde.',
  account: 'Compte', general: 'Général', signInSettings: 'Connexion', flightData: 'Données de vol', backup: 'Sauvegarde', people: 'Personnes', activity: 'Activité',
  name: 'Nom', changePassword: 'Changer le mot de passe', setPassword: 'Définir un mot de passe', currentPassword: 'Mot de passe actuel', newPassword: 'Nouveau mot de passe', passwordChanged: 'Mot de passe changé. Les autres navigateurs ont été déconnectés. Les téléphones restent connectés : vérifie-les dans Téléphones.',
  ssoLinked: 'Ton compte s’ouvre avec l’authentification unique.', ssoNotLinked: 'Relie ton compte pour te connecter sans mot de passe.', link: 'Relier', unlink: 'Délier', linked: 'Authentification unique reliée',
  browsers: 'Navigateurs connectés', thisBrowser: 'Ce navigateur', lastSeen: 'Utilisé {when}', yourData: 'Tes données', used: '{used} utilisés', usedOf: '{used} utilisés sur {total}',
  exportData: 'Télécharger toutes mes données', exportHint: 'Un seul fichier avec tous les vols et tracés. Planar sait le relire.', importHint: 'Lit les fichiers de Planar, Flighty, AirTrail, myFlightradar24, OpenFlights et App in the Air. Ajoute ce qui manque. Rien de ce qui est ici n’est remplacé.', importDone: '{flights} vols et {tracks} tracés ajoutés.', importSkipped: '{skipped} ignorés : déjà ici, annulés, ou date ou aéroport inconnus.', importing: 'Import en cours',
  https: 'Adresse et HTTPS', httpsMode: 'Qui s’occupe du HTTPS ?', httpsOff: 'Un reverse proxy devant Planar', httpsAutomatic: 'Planar, avec un certificat automatique', httpsOwn: 'Planar, avec mon propre certificat',
  httpsOffNote: 'Caddy, Traefik, nginx, un tunnel Cloudflare ou ton NAS gère le certificat. Il n’y a rien d’autre à régler ici.', httpsBefore: 'Avant d’enregistrer',
  httpsNeedsDomain: 'Le nom de domaine mène à ce serveur.', httpsNeedsHttp: 'Le port 80 de ton adresse mène au port 3000 de Planar. Let’s Encrypt y vérifie le domaine.', httpsNeedsPort: 'Le port 443 de ton adresse mène au port {port} de Planar.',
  httpsTerms: 'Les certificats sont gratuits et se renouvellent tout seuls. En enregistrant, tu acceptes les conditions de Let’s Encrypt :', certificate: 'Certificat', certificateHint: 'Au format PEM, avec les certificats intermédiaires après le tien. Les téléphones et les navigateurs signalent un certificat auquel ils ne font pas confiance.',
  privateKey: 'Clé privée', privateKeyHint: 'Au format PEM, sans mot de passe. Elle est gardée chiffrée et n’est plus jamais affichée.', privateKeyPlain: 'Cette page est ouverte sans HTTPS : la clé va traverser ton réseau en clair. Fais-le depuis un réseau de confiance.', chooseFile: 'Choisir un fichier',
  httpsState: 'État', httpsBusy: 'Demande du certificat en cours. Cela prend jusqu’à une minute.', httpsWorks: 'HTTPS fonctionne : tu l’utilises en ce moment.', httpsReady: 'Le certificat est en place. Ouvre l’adresse pour vérifier qu’elle est joignable.', httpsOpen: 'Ouvrir {address}', httpsRetryAt: 'Prochain essai automatique : {when}',
  certificateFor: 'Établi pour', certificateBy: 'Délivré par', certificateUntil: 'Valable jusqu’au', httpsRedirect: 'Toujours utiliser HTTPS', httpsRedirectHint: 'Ceux qui arrivent sans HTTPS sont envoyés à cette adresse.', httpsRedirectLater: 'Ouvre cette page à son adresse https pour activer ce réglage. Ainsi, personne n’est envoyé vers une adresse qui ne s’ouvre pas.',
  httpsErrors: {
    https_domain_unreachable: 'Let’s Encrypt n’arrive pas à joindre ce serveur sur le port 80. Vérifie la redirection de port et le pare-feu.', https_domain_dns: 'Le nom de domaine ne mène encore nulle part. Vérifie ses enregistrements DNS.', https_domain_elsewhere: 'Un autre serveur répond à ce nom de domaine. Vérifie où il mène.',
    https_ca_unreachable: 'L’autorité de certification ne répond pas. Vérifie que ce serveur accède à internet.', https_rate_limited: 'Trop de certificats ont été demandés pour ce domaine. Attends avant de réessayer.', https_refused: 'L’autorité de certification a refusé la demande.',
    https_port_unavailable: 'Le port HTTPS de ce serveur est déjà utilisé.', https_certificate_invalid: 'Le certificat enregistré est inutilisable.', https_certificate_expired: 'Le certificat a expiré. Les navigateurs et les téléphones le refusent : remplace-le.', https_certificate_elsewhere: 'Le certificat a été établi pour une autre adresse. Les navigateurs et les téléphones le refusent.', https_failed: 'HTTPS n’a pas pu démarrer. Le journal du serveur en donne la raison.',
  },
  language: 'Langue', instanceName: 'Nom de l’instance', version: 'Version', database: 'Base de données', snapshots: 'Copies quotidiennes',
  passwordLogin: 'Connexion par mot de passe', oidc: 'Authentification unique (OpenID Connect)', oidcEnabled: 'Utiliser l’authentification unique', issuer: 'Adresse de l’émetteur', issuerHint: 'L’adresse de ton fournisseur, par exemple Authentik, Authelia, Keycloak ou Pocket ID.',
  clientId: 'Identifiant client', clientSecret: 'Secret client', secretSaved: 'Enregistré. Écris pour le remplacer.', redirectUri: 'Adresse de redirection à autoriser chez le fournisseur', tokenAuth: 'Envoi du secret', tokenAuthBasic: 'Dans l’en-tête (basic)', tokenAuthPost: 'Dans le corps (post)',
  scopes: 'Portées', buttonLabel: 'Nom sur le bouton', buttonLabelHint: 'Par exemple Authentik.', autoCreate: 'Créer les comptes automatiquement', autoCreateHint: 'Toute personne acceptée par ton fournisseur obtient un compte ici. À laisser désactivé avec un fournisseur public comme Google.',
  groupsClaim: 'Champ des groupes', allowedGroups: 'Groupes autorisés', allowedGroupsHint: 'Séparés par des virgules. Vide : tout le monde.', adminGroup: 'Groupe des administrateurs', adminGroupHint: 'Ses membres administrent Planar. Vide : choisis les administrateurs dans Personnes.',
  testConnection: 'Tester la connexion', testOk: 'Le fournisseur répond correctement.', advanced: 'Avancé',
  provider: 'Données de vol', providerIntro: 'Les clés enregistrées ici servent à toutes les personnes connectées à cette instance. Vérifie que ton offre chez chaque fournisseur l’autorise.', providerSelect: 'Source principale', statusFallback: 'Utiliser les autres sources en secours', statusFallbackHint: 'Quand la source principale ne connaît pas un vol, a atteint sa limite ou ne répond pas, les autres sources qui ont une clé sont interrogées à leur tour. Chaque statut vient d’une seule source, indiquée dans l’app.', providerProblems: { auth: '{name} a refusé sa clé.', quota: '{name} a atteint sa limite. Elle sera interrogée de nouveau plus tard.' }, flightAwareLicenseHint: 'Donne les horaires prévus jusqu’à un an à l’avance, puis le statut, les retards et les portes à partir de deux jours avant le départ. L’offre Personal est réservée à une seule personne : pour partager cette instance, prends une offre qui l’autorise.', airlabsHint: 'Ne trouve un vol qu’autour du jour de son départ. L’offre gratuite donne les horaires prévus, sans statut, retard, porte ni notification.', apiKey: 'Clé d’API', gateway: 'Origine de la clé', monthlyCalls: 'Requêtes par mois pour l’instance', dailyCalls: 'Requêtes par jour et par personne', zeroNoLimit: '0 : pas de limite.',
  callsUsed: '{today} requêtes aujourd’hui, {month} ce mois-ci', checks: { running: 'La surveillance des vols fonctionne', paused: 'La surveillance est en pause : la limite est atteinte', rejected: 'La surveillance est arrêtée : la clé a été refusée' }, watchedFlights: { one: '{n} vol surveillé', other: '{n} vols surveillés' }, testKey: 'Tester la clé', testKeyHint: 'Utilise une requête.', keyWorks: 'La clé fonctionne.', notConfigured: 'Aucune clé enregistrée',
  perDevice: 'Vols surveillés par téléphone', perInstance: 'Vols surveillés sur l’instance',
  backupOn: 'Les téléphones peuvent sauvegarder leurs vols ici', quota: 'Espace par personne, en Mo', trashDays: 'Jours avant d’effacer la corbeille', snapshotKeep: 'Copies quotidiennes de la base à garder', snapshotHint: 'Gardées dans le dossier de données. Copie ce dossier ailleurs pour survivre à une panne de disque.',
  addPerson: 'Ajouter quelqu’un', role: 'Rôle', admin: 'Administrateur', member: 'Membre', withPassword: 'Donner un mot de passe', withPasswordHint: 'Sans mot de passe, la personne arrive par l’authentification unique avec cette même adresse e-mail.', add: 'Ajouter',
  passwordOnce: 'Mot de passe de {email}. Il ne sera plus affiché.', disable: 'Désactiver', enable: 'Réactiver', disabled: 'Désactivé', resetPassword: 'Nouveau mot de passe', deletePerson: 'Supprimer', deletePersonTitle: 'Supprimer {name} ?', deletePersonBody: 'Ses vols, ses tracés et ses téléphones sont effacés de cette instance. C’est définitif.', neverSignedIn: 'Jamais connecté',
  makeAdmin: 'Rendre administrateur', makeMember: 'Rendre membre', you: 'Toi', lockedBy: 'Fixé par {variable}', noActivity: 'Rien pour l’instant.', offlineTitle: 'L’instance ne répond pas',
  events: {
    setup: 'Instance configurée', login: 'Connexion', login_failed: 'Connexion refusée', oidc_login: 'Connexion par authentification unique', oidc_failed: 'Authentification unique refusée', oidc_linked: 'Authentification unique reliée', oidc_unlinked: 'Authentification unique déliée',
    device_connected: 'Téléphone connecté', device_removed: 'Téléphone déconnecté', password_changed: 'Mot de passe changé', password_reset: 'Mot de passe réinitialisé', settings_changed: 'Réglages modifiés', user_created: 'Compte créé', user_changed: 'Compte modifié', user_deleted: 'Compte supprimé', certificate_requested: 'Certificat demandé',
  },
  errors: {
    offline: 'L’instance est injoignable. Vérifie ta connexion.', wrong_credentials: 'E-mail ou mot de passe incorrect.', rate_limited: 'Trop de tentatives. Attends quelques minutes.', wrong_setup_code: 'Ce n’est pas le code du journal du serveur.',
    weak_password: 'Choisis un mot de passe plus long, avec au moins 10 caractères variés.', invalid_email: 'Entre une adresse e-mail valide.', email_taken: 'Cette adresse e-mail a déjà un compte.', wrong_password: 'Le mot de passe actuel est incorrect.', last_admin: 'Garde au moins un administrateur actif.',
    password_login_disabled: 'La connexion par mot de passe est désactivée ici.', password_required: 'Définis d’abord un mot de passe.', oidc_no_account: 'Aucun compte ne correspond à cette identité. Demande à l’administrateur de t’ajouter.', oidc_link_required: 'Un compte utilise déjà cet e-mail. Connecte-toi avec son mot de passe, puis relie l’authentification unique dans Compte.',
    oidc_not_allowed: 'Ton identité n’est pas dans un groupe autorisé ici.', oidc_expired: 'La connexion a pris trop de temps. Recommence.', oidc_denied: 'Le fournisseur a refusé la connexion.', oidc_failed: 'La réponse du fournisseur n’a pas pu être vérifiée. Le journal du serveur en donne la raison.', oidc_unreachable: 'Le fournisseur ne répond pas à cette adresse.', oidc_disabled: 'L’authentification unique n’est pas configurée.',
    oidc_already_linked: 'Cette identité est reliée à un autre compte.', oidc_no_email: 'Le fournisseur n’a pas transmis d’adresse e-mail.', account_disabled: 'Ce compte est désactivé.', invalid_import: 'Planar ne sait pas lire ce fichier. Choisis un export de Planar, Flighty, AirTrail, myFlightradar24, OpenFlights ou App in the Air.', invalid_backup: 'Ce fichier contient des données que Planar ne sait pas lire.', quota_exceeded: 'Il ne reste pas assez de place sur ce compte.', too_large: 'Ce fichier est trop gros.', busy: 'L’instance traite déjà d’autres transferts. Réessaie dans un instant.', sign_in_busy: 'Trop de connexions en même temps. Réessaie dans un instant.', https_required: 'Utilise l’adresse https de cette instance.',
    provider_auth_failed: 'Le fournisseur de données de vol a refusé cette clé.', provider_rate_limited: 'La limite de requêtes est atteinte.', provider_not_configured: 'Enregistre d’abord une clé.', already_set_up: 'Cette instance est déjà configurée. Connecte-toi.',
  },
  settingRange: 'Entre un nombre entier de {min} à {max}.',
  settingErrors: {
    'before your own account': 'Relie d’abord ton propre compte à l’authentification unique, dans Compte.', 'without single sign-on': 'Active d’abord l’authentification unique.', 'must be on while': 'Garde la connexion par mot de passe pendant que tu changes de fournisseur.',
    'must use HTTPS': 'L’adresse doit commencer par https.', 'full address': 'Entre une adresse complète, comme https://planar.example.org.', 'plain web address': 'Entre une adresse sans identifiant ni paramètre.', 'contain a path': 'Entre l’adresse sans rien après le nom.',
    'not a certificate': 'Ce n’est pas un certificat au format PEM.', 'not a private key': 'Ce n’est pas une clé privée au format PEM.', 'protected by a password': 'Cette clé est protégée par un mot de passe. Enregistre-la d’abord sans.', 'does not belong': 'Cette clé ne correspond pas au certificat.', 'has expired': 'Ce certificat a expiré.', 'another address': 'Ce certificat a été établi pour une autre adresse.', 'cannot be used by': 'Ce certificat est inutilisable ici.', 'public domain': 'Un certificat automatique demande un nom de domaine public, pas une adresse IP ni un nom local.', 'needs a certificate here': 'Active d’abord un certificat.', 'from the https address': 'Ouvre d’abord cette page à son adresse https.',
    'include openid': 'Garde openid dans la liste.', 'is required': 'Ce champ est obligatoire.', 'characters or fewer': 'C’est trop long.', 'invalid characters': 'Certains caractères ne sont pas acceptés.',
  },
  unknownError: 'Un problème est survenu : {message}',
};

export type Language = 'en' | 'fr';
const STORAGE = 'planar.language';
const detect = (): Language => {
  const saved = localStorage.getItem(STORAGE);
  if (saved === 'en' || saved === 'fr') return saved;
  return navigator.languages.find((l) => /^(en|fr)\b/.test(l))?.startsWith('fr') ? 'fr' : 'en';
};
export let language: Language = detect();
export let t: Dictionary = language === 'fr' ? fr : en;
document.documentElement.lang = language;

export function setLanguage(next: Language): void {
  localStorage.setItem(STORAGE, next);
  language = next;
  t = next === 'fr' ? fr : en;
  document.documentElement.lang = next;
}

export const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ''));
export const count = (forms: { one: string; other: string }, n: number) =>
  fill(new Intl.PluralRules(language).select(n) === 'one' ? forms.one : forms.other, { n: number(n) });

export const number = (value: number, digits = 0) => new Intl.NumberFormat(language, { maximumFractionDigits: digits }).format(value);
export const kilometers = (meters: number) => `${number(meters / 1000)} km`;
export const meters = (value: number) => `${number(value)} m`;
export const speed = (mps: number) => `${number(mps * 3.6)} km/h`;
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${number(Math.floor(minutes / 60))} h ${String(minutes % 60).padStart(2, '0')}`;
}
export function bytes(value: number): string {
  const units = language === 'fr' ? ['o', 'ko', 'Mo', 'Go', 'To'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  const power = Math.min(4, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024)));
  return `${number(value / 1024 ** power, power > 1 ? 1 : 0)} ${units[power]}`;
}
/** A calendar date: noon keeps it on the same day in every time zone. */
export const date = (iso: string, options: Intl.DateTimeFormatOptions) => new Date(`${iso}T12:00:00`).toLocaleDateString(language, options);
export const moment = (time: number) => new Date(time).toLocaleString(language, { dateStyle: 'medium', timeStyle: 'short' });
export function ago(time: number): string {
  const seconds = (time - Date.now()) / 1000;
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  for (const [unit, size] of [['day', 86_400], ['hour', 3600], ['minute', 60]] as const) if (-seconds >= size) return format.format(Math.round(seconds / size), unit);
  return format.format(0, 'second');
}
