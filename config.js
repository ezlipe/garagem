// Valores públicos do app web no Firebase; quem protege os dados são as regras em firestore.rules.
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyAIsqRrDL_7VRhFSwtP-KgbI6WZ-cJiA9U",
  authDomain: "garagem-17158.firebaseapp.com",
  projectId: "garagem-17158",
  storageBucket: "garagem-17158.firebasestorage.app",
  messagingSenderId: "676404574505",
  appId: "1:676404574505:web:430e34061cf9740eba9f38"
};
// App Check: chave DO SITE (pública) do reCAPTCHA Enterprise. Vazio = desligado.
// Antes de preencher, publique no Cloudflare o worker/frete.js atual.
window.APPCHECK_KEY = '6LdyvlYuAAAAAB6_rZEjqctQ9Qgnz5A0PrW4wK3a';
// Endereço do servidor de frete (worker/frete.js). Vazio = frete simulado.
window.FRETE_URL = 'https://g164-frete.felipe-farias97.workers.dev';
