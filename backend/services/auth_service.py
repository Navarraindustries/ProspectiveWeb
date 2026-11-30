"""JWT authentication helpers + FastAPI dependencies — Session D.

Token format: Bearer JWT (HS256).
Secret key: env var JWT_SECRET or auto-generated and persisted to secrets/jwt_secret.txt
(outside the public /data mount; an old data/jwt_secret.txt is migrated, see below).

Dependencies (for use in FastAPI endpoint signatures)
-----------------------------------------------------
get_optional_user(db, credentials)  -> User | None   (never raises)
get_current_user(user)              -> User | None   (never raises)
require_user(user)                  -> User          (raises HTTP 401)
"""
from __future__ import annotations

import logging
import os
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Annotated

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
# PyJWT. python-jose quedó sin mantenimiento y con vulnerabilidades sin
# arreglo (también en su dependencia ecdsa); los tokens HS256 son los mismos,
# así que las sesiones abiertas siguen valiendo.
import jwt
from jwt import InvalidTokenError as JWTError
import bcrypt
from sqlalchemy.orm import Session

from services.database import SessionLocal, get_db
from services.db_models import User

logger = logging.getLogger(__name__)

# ── JWT configuration ──────────────────────────────────────────────────────── #

ALGORITHM               = "HS256"
ACCESS_TOKEN_EXPIRE_MIN = 60 * 24   # 24 hours

# NEVER under data/: main.py mounts that directory as public StaticFiles, so a
# secret stored there was downloadable at /data/jwt_secret.txt — enough for
# anyone to mint a valid admin token. Kept beside the private user_files/ and
# study_files/ stores instead.
_SECRET_FILE     = Path(__file__).resolve().parents[1] / "secrets" / "jwt_secret.txt"
_LEGACY_SECRET_FILE = Path(__file__).resolve().parents[1] / "data" / "jwt_secret.txt"


def _load_or_generate_secret() -> str:
    if env := os.environ.get("JWT_SECRET"):
        return env
    if _SECRET_FILE.exists():
        return _SECRET_FILE.read_text().strip()

    _SECRET_FILE.parent.mkdir(parents=True, exist_ok=True)
    if _LEGACY_SECRET_FILE.exists():
        # Migrate the previously public key out of data/ and remove the exposed
        # copy. Reusing the same value keeps existing tokens and logins valid.
        key = _LEGACY_SECRET_FILE.read_text().strip()
        _SECRET_FILE.write_text(key)
        try:
            _LEGACY_SECRET_FILE.unlink()
            logger.warning("Moved JWT secret out of the public data/ directory")
        except OSError:
            logger.error("Could not delete the public JWT secret at %s — remove it by hand",
                         _LEGACY_SECRET_FILE)
        return key

    key = secrets.token_hex(32)
    _SECRET_FILE.write_text(key)
    logger.info("Generated new JWT secret key at %s", _SECRET_FILE)
    return key


SECRET_KEY = _load_or_generate_secret()

# ── Password hashing ───────────────────────────────────────────────────────── #

# bcrypt directamente: passlib, que lo envolvía, no se mantiene desde 2020 (y
# su 1.7 no funciona con bcrypt 5). Los hashes son los mismos («$2b$12$…»), así
# que las contraseñas guardadas siguen valiendo. bcrypt solo mira los 72
# primeros bytes: se cortan aquí, igual que hacía passlib.


def _bytes_de(password: str) -> bytes:
    return password.encode("utf-8")[:72]


#: Coste de bcrypt: 12 en producción. PROSPECTIVE_BCRYPT_ROUNDS lo baja en los
#: tests (conftest.py): cada hash a 12 tarda ~250 ms y la batería crea cientos
#: de cuentas. verify_password lee el coste del propio hash, así que un hash
#: hecho con uno vale con cualquier otro valor de esta variable.
def _rondas() -> int:
    try:
        return max(4, min(15, int(os.environ.get("PROSPECTIVE_BCRYPT_ROUNDS", "12"))))
    except ValueError:
        return 12


def get_password_hash(password: str) -> str:
    return bcrypt.hashpw(_bytes_de(password), bcrypt.gensalt(rounds=_rondas())).decode("ascii")


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(_bytes_de(plain), (hashed or "").encode("ascii"))
    except ValueError:      # hash vacío o con otro formato
        return False


# ── User queries ───────────────────────────────────────────────────────────── #

def get_user_by_username(db: Session, username: str) -> User | None:
    return db.query(User).filter(User.username == username, User.is_active == True).first()


# Dónde escribir cuando una cuenta no puede entrar. El frontend tiene la misma
# dirección en frontend/src/lib/contacto.ts; si cambia, cambian las dos.
CONTACTO_ADMIN = "ingprospective@skullapp.tech"


class AuthError(Exception):
    """Raised on login when the account exists but cannot sign in (pending/rejected)."""


def authenticate_user(db: Session, username: str, password: str) -> User | None:
    """Return User on success, None on bad credentials.

    Raises AuthError with a user-facing message when the account exists but its
    status blocks login (pending approval / rejected / disabled).

    El estado se mira ANTES que la contraseña. Al revés, una cuenta bloqueada
    contestaba 401 con la contraseña mal y 403 con la buena: quien probara
    contraseñas contra una cuenta desactivada sabía en qué momento acertaba.
    Ahora una cuenta bloqueada contesta lo mismo diga lo que diga la
    contraseña. Lo que se revela es que la cuenta existe y está bloqueada, y
    eso vale menos que una contraseña, que suele repetirse en otros sitios.
    """
    user = db.query(User).filter(User.username == username.strip()).first()
    if user is None:
        # El mismo trabajo que con una cuenta real: sin esto, un usuario que no
        # existe contestaba al instante y uno que existe tardaba lo que bcrypt,
        # y el tiempo de respuesta decía qué nombres hay.
        verify_password(password, _hash_de_relleno())
        return None

    status_val = getattr(user, "status", User.STATUS_ACTIVE)
    if status_val == User.STATUS_PENDING:
        raise AuthError(
            "Tu cuenta está pendiente de aprobación. Un administrador debe "
            "activarla antes de que puedas iniciar sesión. "
            f"Para consultas, escribe a {CONTACTO_ADMIN}."
        )
    if status_val == User.STATUS_REJECTED:
        raise AuthError(f"Tu solicitud de registro fue rechazada. Para consultas, escribe a {CONTACTO_ADMIN}.")
    if not user.is_active:
        raise AuthError(f"Cuenta desactivada. Para consultas, escribe a {CONTACTO_ADMIN}.")

    if not verify_password(password, user.hashed_password):
        return None
    return user


_RELLENO: str | None = None


def _hash_de_relleno() -> str:
    global _RELLENO
    if _RELLENO is None:
        _RELLENO = get_password_hash("relleno-para-igualar-el-tiempo")
    return _RELLENO


# ── Self-registration + admin approval ─────────────────────────────────────── #

_VALID_ROLES = ("admin", "medico", "residente", "viewer")


def create_pending_user(
    db: Session, *, active: bool = False, role: str = "medico", **fields
) -> tuple[User | None, str]:
    """Create an account from the professional-profile fields.

    Default: a **pending** (inactive) self-registration. When `active=True`
    (admin-created), the account is immediately usable with the given `role`.
    """
    username = str(fields.get("username", "")).strip()
    password = str(fields.get("password", ""))
    if len(username) < 3:
        return None, "El nombre de usuario debe tener al menos 3 caracteres."
    # Solo lo que se puede escribir y leer sin ambigüedad. El registro es
    # público y antes aceptaba cualquier texto (espacios, saltos de línea,
    # caracteres de control) de cualquier longitud.
    import re
    if not re.fullmatch(r"[A-Za-z0-9._@-]{3,64}", username):
        return None, ("El nombre de usuario solo puede llevar letras sin tilde, números y . _ - @ "
                      "(de 3 a 64 caracteres).")
    if len(password) < 8:
        return None, "La contraseña debe tener al menos 8 caracteres."
    if db.query(User).filter(User.username == username).first() is not None:
        return None, f"El usuario '{username}' ya existe."
    role = role if role in _VALID_ROLES else "medico"

    user = User(
        username        = username,
        hashed_password = get_password_hash(password),
        full_name       = str(fields.get("full_name", "")).strip(),
        role            = role if active else "medico",
        institution     = str(fields.get("hospital", "")).strip(),
        is_active       = bool(active),
        # F1-87: si la creó un administrador, la contraseña inicial la conoce él;
        # quien se registra por su cuenta ya eligió la suya.
        must_change_password = bool(active),
        status          = User.STATUS_ACTIVE if active else User.STATUS_PENDING,
        national_id     = str(fields.get("national_id", "")).strip(),
        professional_id = str(fields.get("professional_id", "")).strip(),
        specialty       = str(fields.get("specialty", "")).strip(),
        university       = str(fields.get("university", "")).strip(),
        hospital        = str(fields.get("hospital", "")).strip(),
        position        = str(fields.get("position", "")).strip(),
        orcid           = str(fields.get("orcid", "")).strip(),
        photo_path      = str(fields.get("photo_path", "")).strip(),
        cv_path         = str(fields.get("cv_path", "")).strip(),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    logger.info("%s created: %s (%s)", "Admin user" if active else "Signup request", username, user.specialty)
    return user, ""


def get_pending_users(db: Session) -> list[User]:
    return (
        db.query(User)
        .filter(User.status == User.STATUS_PENDING)
        .order_by(User.created_at)
        .all()
    )


def approve_user(db: Session, user_id: int) -> tuple[bool, str]:
    user = db.get(User, user_id)
    if user is None:
        return False, "Usuario no encontrado."
    user.is_active = True
    user.status = User.STATUS_ACTIVE
    user.rejected_at = None
    db.commit()
    logger.info("User approved: %s", user.username)
    return True, ""


def reject_user(db: Session, user_id: int) -> tuple[bool, str]:
    user = db.get(User, user_id)
    if user is None:
        return False, "Usuario no encontrado."
    user.status = User.STATUS_REJECTED
    user.is_active = False
    user.rejected_at = datetime.now(timezone.utc).replace(tzinfo=None)  # UTC sin zona, como created_at
    db.commit()
    logger.info("User rejected: %s", user.username)
    return True, ""


# ── JWT creation / parsing ─────────────────────────────────────────────────── #

def create_access_token(
    subject: str,
    expires_delta: timedelta | None = None,
    version: int = 0,
) -> str:
    """Create a signed JWT with sub=subject, exp and the user's token version."""
    expire = datetime.now(timezone.utc) + (
        expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MIN)
    )
    payload = {"sub": subject, "exp": expire, "ver": int(version or 0)}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def revocar_tokens(user: User) -> None:
    """Deja sin valor todos los tokens emitidos hasta ahora para `user` (hay
    que hacer commit). Los nuevos se firman con la versión siguiente."""
    user.token_version = int(user.token_version or 0) + 1


def decode_token(token: str) -> dict:
    """Decode and verify a JWT.  Raises JWTError on failure."""
    return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])


# ── FastAPI security scheme ────────────────────────────────────────────────── #

# auto_error=False → returns None instead of 403 when no token is present
_bearer = HTTPBearer(auto_error=False)

# The browser cannot attach an Authorization header to an <img src> or to the
# requests vtk.js makes for .vtp meshes, so the same token is also issued as a
# cookie. SameSite=Lax keeps it off cross-site requests, and the frontend is
# served same-origin (Vite proxies /api, /data and /static to the backend).
COOKIE_NAME = "prospective_token"


def token_from_request(request: Request | None,
                       credentials: HTTPAuthorizationCredentials | None) -> str | None:
    """The bearer token, from the Authorization header or the session cookie."""
    if credentials is not None:
        return credentials.credentials
    if request is not None:
        return request.cookies.get(COOKIE_NAME) or None
    return None


def user_for_token(db: Session, token: str | None) -> User | None:
    """Resolve a token to a user. Returns None for missing/invalid/expired."""
    if not token:
        return None
    try:
        payload = decode_token(token)
    except JWTError:
        return None
    username: str = payload.get("sub", "")
    if not username:
        return None
    user = get_user_by_username(db, username)
    # Un token de antes de cerrar sesión o de cambiar la contraseña ya no vale.
    if user is not None and int(payload.get("ver", 0) or 0) != int(user.token_version or 0):
        return None
    return user


def get_optional_user(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    db: Annotated[Session, Depends(get_db)],
) -> User | None:
    """Verify the JWT from the Authorization header, falling back to the cookie.

    Returns the User on success, None when no/invalid token is provided.
    Never raises — use require_user when authentication is mandatory.
    """
    return user_for_token(db, token_from_request(request, credentials))


def get_current_user(
    user: Annotated[User | None, Depends(get_optional_user)],
) -> User | None:
    """Alias of get_optional_user (explicit naming for endpoint signatures)."""
    return user


#: Lo único que puede hacer una cuenta que aún lleva la contraseña inicial.
_ALLOWED_BEFORE_PASSWORD_CHANGE = ("/api/auth/change-password", "/api/auth/logout", "/api/auth/me")
MUST_CHANGE_DETAIL = "Debes cambiar la contraseña inicial antes de continuar."


def require_user(
    request: Request,
    user: Annotated[User | None, Depends(get_optional_user)],
) -> User:
    """Dependency that enforces authentication.  Raises HTTP 401 if no valid token.

    Y 403 mientras la cuenta lleve la contraseña inicial conocida: sin esto,
    `admin` / `admin123` seguía valiendo indefinidamente en cualquier
    instalación en la que nadie se acordara de cambiarla."""
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required — provide a valid Bearer token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if user.must_change_password and not request.url.path.startswith(_ALLOWED_BEFORE_PASSWORD_CHANGE):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=MUST_CHANGE_DETAIL)
    return user


def require_admin(
    user: Annotated[User, Depends(require_user)],
) -> User:
    """Dependency that enforces the admin role.  Raises HTTP 403 otherwise."""
    if user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Se requieren permisos de administrador.",
        )
    return user


# ── DB seeding ─────────────────────────────────────────────────────────────── #

def seed_default_user(db: Session) -> None:
    """Crea la cuenta `admin` en el primer arranque (solo si no hay usuarios).

    La contraseña inicial ya no es una fija escrita en el código: con una
    conocida, en una instalación nueva el primero que llegaba se quedaba con la
    cuenta. Ahora es ADMIN_INITIAL_PASSWORD si viene, o una al azar que se
    escribe en `secrets/admin_inicial.txt` (fuera de git y de la imagen). Hay que
    cambiarla al entrar. `admin123` solo con PROSPECTIVE_ALLOW_DEFAULT_ADMIN_PASSWORD=1
    (tests y desarrollo local).
    """
    if db.query(User).count() > 0:
        flag_default_password(db)
        return
    if _default_password_allowed():
        inicial, donde = "admin123", "admin123 (solo desarrollo)"
    elif os.environ.get("ADMIN_INITIAL_PASSWORD"):
        inicial, donde = os.environ["ADMIN_INITIAL_PASSWORD"], "la de ADMIN_INITIAL_PASSWORD"
    else:
        import secrets as _secrets
        inicial = _secrets.token_urlsafe(12)
        _ADMIN_INICIAL_FILE.parent.mkdir(parents=True, exist_ok=True)
        _ADMIN_INICIAL_FILE.write_text(inicial + chr(10), encoding="utf-8")
        donde = f"la escrita en {_ADMIN_INICIAL_FILE}"
    admin = User(
        username        = "admin",
        hashed_password = get_password_hash(inicial),
        full_name       = "Administrador",
        role            = "admin",
        institution     = "SkullApp",
        must_change_password = not _default_password_allowed(),
    )
    db.add(admin)
    db.commit()
    logger.warning("Cuenta admin creada; contraseña inicial: %s. Hay que cambiarla al entrar.", donde)


_ADMIN_INICIAL_FILE = Path(__file__).resolve().parents[1] / "secrets" / "admin_inicial.txt"


def _default_password_allowed() -> bool:
    """`PROSPECTIVE_ALLOW_DEFAULT_ADMIN_PASSWORD=1`: para los tests y para
    desarrollo local, donde obligar a cambiar `admin123` en cada base nueva
    solo estorba. Nunca en una instalación con datos de pacientes."""
    return os.environ.get("PROSPECTIVE_ALLOW_DEFAULT_ADMIN_PASSWORD", "") == "1"


def flag_default_password(db: Session) -> None:
    """Marca al `admin` de una instalación ANTERIOR que sigue con `admin123`.

    La columna nace a False en las bases que ya existían; sin esto, justo las
    instalaciones que nunca cambiaron la contraseña se quedarían sin obligación
    de hacerlo. Una verificación de hash por arranque."""
    if _default_password_allowed():
        return
    admin = db.query(User).filter(User.username == "admin").first()
    if admin is None or admin.must_change_password:
        return
    if verify_password("admin123", admin.hashed_password):
        admin.must_change_password = True
        db.commit()
        logger.warning("The admin account still uses the default password: it must be changed at next login.")
