/* =========================================================
   google-contacts.js — Client-Side Google Contacts (People API)
   Auth via Firebase Auth GoogleAuthProvider (popup, in-memory token only).
   Token TIDAK pernah disimpan di localStorage / sessionStorage.
   ========================================================= */
(function (w) {
  'use strict';

  var SCOPES = [
    'https://www.googleapis.com/auth/contacts',
    'https://www.googleapis.com/auth/contacts.other.readonly',
    'https://www.googleapis.com/auth/contacts.readonly',
    'https://www.googleapis.com/auth/directory.readonly',
    'https://www.googleapis.com/auth/user.addresses.read',
    'https://www.googleapis.com/auth/user.birthday.read',
    'https://www.googleapis.com/auth/user.emails.read',
    'https://www.googleapis.com/auth/user.gender.read',
    'https://www.googleapis.com/auth/user.organization.read',
    'https://www.googleapis.com/auth/user.phonenumbers.read'
  ];

  var FIREBASE_CDN_APP = 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
  var FIREBASE_CDN_AUTH = 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';

  // In-memory auth & token cache only (never persisted to storage)
  var _sdkPromise = null;
  var _auth = null;
  var _authMod = null;
  var _provider = null;
  var _isSigningIn = false;
  var _cachedAccessToken = null;
  var _currentUser = null;
  var _listeners = [];

  function notify() {
    var snap = getState();
    _listeners.slice().forEach(function (fn) {
      try { fn(snap); } catch (e) {}
    });
  }

  function getState() {
    return {
      signedIn: !!(_cachedAccessToken && _currentUser),
      isSigningIn: _isSigningIn,
      user: _currentUser ? {
        email: _currentUser.email || '',
        displayName: _currentUser.displayName || ''
      } : null
    };
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    _listeners.push(fn);
    return function () {
      _listeners = _listeners.filter(function (item) { return item !== fn; });
    };
  }

  function clearToken(keepUser) {
    _cachedAccessToken = null;
    if (!keepUser) _currentUser = null;
    notify();
  }

  function ensureInitialized() {
    if (_auth && _authMod && _provider) return Promise.resolve();
    if (_sdkPromise) return _sdkPromise;

    _sdkPromise = fetch('/api/firebase-client-config', {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    })
      .then(function (resp) {
        return resp.json().catch(function () { return null; }).then(function (data) {
          if (!resp.ok || !data || !data.ok || !data.config) {
            throw new Error((data && data.error) || 'Konfigurasi Google Contacts belum tersedia di server.');
          }
          return data.config;
        });
      })
      .then(function (config) {
        return Promise.all([
          import(FIREBASE_CDN_APP),
          import(FIREBASE_CDN_AUTH)
        ]).then(function (mods) {
          var appMod = mods[0];
          var authMod = mods[1];
          var existingApps = (typeof appMod.getApps === 'function') ? appMod.getApps() : [];
          var app = existingApps.length ? existingApps[0] : appMod.initializeApp(config);
          _auth = authMod.getAuth(app);
          _authMod = authMod;
          _provider = new authMod.GoogleAuthProvider();
          SCOPES.forEach(function (scope) { _provider.addScope(scope); });

          authMod.onAuthStateChanged(_auth, function (user) {
            if (user) {
              _currentUser = user;
              if (!_cachedAccessToken && !_isSigningIn) {
                _cachedAccessToken = null;
              }
            } else {
              _currentUser = null;
              _cachedAccessToken = null;
            }
            notify();
          });
        });
      })
      .catch(function (err) {
        _sdkPromise = null;
        throw err;
      });

    return _sdkPromise;
  }

  function signIn() {
    return ensureInitialized().then(function () {
      _isSigningIn = true;
      notify();
      return _authMod.signInWithPopup(_auth, _provider)
        .then(function (result) {
          var cred = _authMod.GoogleAuthProvider.credentialFromResult(result);
          if (!cred || !cred.accessToken) {
            throw new Error('Token akses Google Contacts tidak diterima.');
          }
          _cachedAccessToken = cred.accessToken;
          _currentUser = result.user || null;
          _isSigningIn = false;
          notify();
          return getState();
        })
        .catch(function (err) {
          _isSigningIn = false;
          notify();
          throw err;
        });
    });
  }

  function signOut() {
    _cachedAccessToken = null;
    _currentUser = null;
    notify();
    if (!_auth || !_authMod) return Promise.resolve();
    return _authMod.signOut(_auth).catch(function () {});
  }

  function digitsOnly(s) {
    return String(s || '').replace(/\D+/g, '');
  }

  function phoneVariants(rawPhone) {
    var d = digitsOnly(rawPhone);
    if (!d) return [];
    var set = {};
    set[d] = true;
    if (d.indexOf('62') === 0 && d.length > 4) {
      set['0' + d.slice(2)] = true;
      set[d.slice(2)] = true;
    } else if (d.indexOf('0') === 0 && d.length > 4) {
      set['62' + d.slice(1)] = true;
      set[d.slice(1)] = true;
    }
    return Object.keys(set);
  }

  function phonesMatch(p1, p2) {
    var v1 = phoneVariants(p1);
    var v2 = phoneVariants(p2);
    for (var i = 0; i < v1.length; i++) {
      if (v2.indexOf(v1[i]) !== -1) return true;
    }
    return false;
  }

  function peopleFetch(url, opts) {
    if (!_cachedAccessToken) {
      var authErr = new Error('Silakan hubungkan akun Google terlebih dahulu.');
      authErr.status = 401;
      return Promise.reject(authErr);
    }
    opts = opts || {};
    var headers = Object.assign({
      Authorization: 'Bearer ' + _cachedAccessToken,
      Accept: 'application/json'
    }, opts.headers || {});

    return fetch(url, Object.assign({}, opts, { headers: headers })).then(function (resp) {
      return resp.json().catch(function () { return null; }).then(function (data) {
        if (resp.status === 401) {
          clearToken(true);
          var e401 = new Error('Sesi Google Contacts berakhir. Silakan masuk ulang.');
          e401.status = 401;
          throw e401;
        }
        if (!resp.ok) {
          var msg = (data && data.error && data.error.message) || ('Google Contacts error (HTTP ' + resp.status + ')');
          var err = new Error(msg);
          err.status = resp.status;
          throw err;
        }
        return data;
      });
    });
  }

  function searchContactByPhone(phoneLocal, phoneIntl) {
    var query = phoneLocal || phoneIntl || '';
    if (!query) return Promise.resolve(null);
    var url = 'https://people.googleapis.com/v1/people:searchContacts?readMask=names,phoneNumbers,biographies&pageSize=10&query=' + encodeURIComponent(query);
    return peopleFetch(url, { method: 'GET' }).then(function (data) {
      var results = (data && Array.isArray(data.results)) ? data.results : [];
      for (var i = 0; i < results.length; i++) {
        var person = results[i] && results[i].person;
        if (!person) continue;
        var phones = Array.isArray(person.phoneNumbers) ? person.phoneNumbers : [];
        var matched = phones.some(function (pn) {
          return phonesMatch(pn && (pn.value || pn.canonicalForm), phoneLocal) ||
            phonesMatch(pn && (pn.value || pn.canonicalForm), phoneIntl);
        });
        if (matched) return person;
      }
      return null;
    });
  }

  function buildPersonBody(payload) {
    var display = String(payload.display || payload.name || 'Pelanggan').trim();
    var givenName = String(payload.givenName || display).trim();
    var phoneLocal = String(payload.phoneLocal || '').trim();
    var phoneIntl = String(payload.phoneIntl || '').replace(/^\+/, '').trim();
    var note = String(payload.note || '').trim();

    var phoneNumbers = [];
    if (phoneLocal) {
      phoneNumbers.push({ value: phoneLocal, type: 'mobile' });
    }
    if (phoneIntl && ('+' + phoneIntl) !== phoneLocal && phoneIntl !== phoneLocal) {
      phoneNumbers.push({ value: '+' + phoneIntl, type: 'work' });
    }

    var body = {
      names: [{ givenName: display, unstructuredName: display || givenName }],
      phoneNumbers: phoneNumbers
    };
    if (note) {
      body.biographies = [{ value: note, contentType: 'TEXT_PLAIN' }];
    }
    return body;
  }

  function createContact(payload) {
    var body = buildPersonBody(payload);
    return peopleFetch('https://people.googleapis.com/v1/people:createContact?personFields=names,phoneNumbers,biographies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function updateContact(existingPerson, payload) {
    if (!existingPerson || !existingPerson.resourceName || !existingPerson.etag) {
      return Promise.reject(new Error('Data kontak lama tidak lengkap untuk diperbarui.'));
    }
    var body = buildPersonBody(payload);
    body.etag = existingPerson.etag;
    var url = 'https://people.googleapis.com/v1/' + existingPerson.resourceName +
      ':updateContact?updatePersonFields=names,phoneNumbers,biographies&personFields=names,phoneNumbers,biographies';
    return peopleFetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function signInButtonHtml(id) {
    return '<button type="button" class="gsi-material-button" id="' + (id || 'mcBtnGoogleSignIn') + '">' +
      '<div class="gsi-material-button-state"></div>' +
      '<div class="gsi-material-button-content-wrapper">' +
        '<div class="gsi-material-button-icon">' +
          '<svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style="display:block;">' +
            '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>' +
            '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>' +
            '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>' +
            '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>' +
            '<path fill="none" d="M0 0h48v48H0z"></path>' +
          '</svg>' +
        '</div>' +
        '<span class="gsi-material-button-contents">Sign in with Google</span>' +
      '</div>' +
    '</button>';
  }

  w.GoogleContacts = {
    SCOPES: SCOPES,
    getState: getState,
    onChange: onChange,
    signIn: signIn,
    signOut: signOut,
    searchContactByPhone: searchContactByPhone,
    createContact: createContact,
    updateContact: updateContact,
    signInButtonHtml: signInButtonHtml
  };
})(window);
