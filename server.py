#!/usr/bin/env python3
"""Serve the local tracker and import Excel workbooks without uploading them."""

from __future__ import annotations

import io
import json
import os
import posixpath
import re
import tempfile
import uuid
import zipfile
from email import policy
from email.parser import BytesParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
import xml.etree.ElementTree as ET


APP_DIR = Path(__file__).resolve().parent
STATE_FILE = APP_DIR / "data.json"
HOST = "127.0.0.1"
PORT = 8000
APP_VERSION = "11"
MAX_UPLOAD_BYTES = 15 * 1024 * 1024
MAX_STATE_BYTES = 5 * 1024 * 1024
MAX_EXPANDED_BYTES = 30 * 1024 * 1024
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
DOC_REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
DEFAULT_STATE = {
    "applications": [],
    "companies": [],
    "referrals": [],
    "pending": [],
    "baseline": {"applied": 0, "rejected": 0, "process": 0, "awaiting": 0},
    "manualCounts": {"applied": 0, "rejected": 0, "process": 0},
}


def column_index(cell_reference: str) -> int:
    letters = re.match(r"[A-Z]+", cell_reference.upper())
    if not letters:
        raise ValueError(f"Invalid worksheet cell reference: {cell_reference}")
    result = 0
    for character in letters.group(0):
        result = result * 26 + ord(character) - ord("A") + 1
    return result - 1


def text_value(cell: ET.Element, shared_strings: list[str]) -> str:
    cell_type = cell.get("t")
    if cell_type == "inlineStr":
        return "".join(cell.itertext()).strip()
    value = cell.find(f"{{{MAIN_NS}}}v")
    if value is None or value.text is None:
        return ""
    raw = value.text
    if cell_type == "s":
        index = int(raw)
        if index < 0 or index >= len(shared_strings):
            raise ValueError("Workbook contains an invalid shared string reference.")
        return shared_strings[index].strip()
    return raw.strip()


def worksheet_rows(
    archive: zipfile.ZipFile, worksheet_path: str, shared_strings: list[str]
) -> list[dict[int, str]]:
    root = ET.fromstring(archive.read(worksheet_path))
    result: list[dict[int, str]] = []
    for row in root.findall(f".//{{{MAIN_NS}}}sheetData/{{{MAIN_NS}}}row"):
        values: dict[int, str] = {}
        for cell in row.findall(f"{{{MAIN_NS}}}c"):
            reference = cell.get("r")
            if reference:
                values[column_index(reference)] = text_value(cell, shared_strings)
        result.append(values)
    return result


def normalized(value: str) -> str:
    return re.sub(r"[^a-z0-9]", "", value.casefold())


def find_row(rows: list[dict[int, str]], cell_index: int, value: str) -> int | None:
    target = normalized(value)
    for index, row in enumerate(rows):
        if normalized(row.get(cell_index, "")) == target:
            return index
    return None


def new_record(**values: object) -> dict[str, object]:
    return {"id": str(uuid.uuid4()), **values}


def validate_state(state: object) -> dict[str, object]:
    if not isinstance(state, dict):
        raise ValueError("Saved state must be a JSON object.")
    if any(not isinstance(state.get(key), list) for key in ("applications", "companies", "referrals", "pending")):
        raise ValueError("Saved state is missing one or more application lists.")
    if not isinstance(state.get("baseline"), dict) or not isinstance(state.get("manualCounts"), dict):
        raise ValueError("Saved state is missing its counter values.")
    return state


def read_state() -> tuple[dict[str, object], bool]:
    if not STATE_FILE.exists():
        return json.loads(json.dumps(DEFAULT_STATE)), False
    with STATE_FILE.open("r", encoding="utf-8") as state_file:
        return validate_state(json.load(state_file)), True


def write_state(state: dict[str, object]) -> None:
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w", encoding="utf-8", dir=APP_DIR, prefix=".data-", suffix=".tmp", delete=False
        ) as state_file:
            temporary_path = Path(state_file.name)
            json.dump(state, state_file, ensure_ascii=False, indent=2)
            state_file.write("\n")
            state_file.flush()
            os.fsync(state_file.fileno())
        os.replace(temporary_path, STATE_FILE)
    finally:
        if temporary_path is not None and temporary_path.exists():
            temporary_path.unlink()


def workbook_data(data: bytes) -> dict[str, object]:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as error:
        raise ValueError("This file is not a valid .xlsx workbook.") from error

    with archive:
        if sum(item.file_size for item in archive.infolist()) > MAX_EXPANDED_BYTES:
            raise ValueError("The Excel workbook is too large to import.")
        required = {"xl/workbook.xml", "xl/_rels/workbook.xml.rels"}
        if not required.issubset(archive.namelist()):
            raise ValueError("This .xlsx file is missing its workbook metadata.")

        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        relationships = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        targets = {
            relation.get("Id"): relation.get("Target", "")
            for relation in relationships.findall(f"{{{PKG_REL_NS}}}Relationship")
        }
        worksheets: list[list[dict[int, str]]] = []
        for sheet in workbook.findall(f".//{{{MAIN_NS}}}sheet"):
            relationship_id = sheet.get(f"{{{DOC_REL_NS}}}id")
            target = targets.get(relationship_id, "")
            if not target:
                continue
            worksheet_path = (
                target.lstrip("/")
                if target.startswith("/")
                else posixpath.normpath(posixpath.join("xl", target))
            )
            if worksheet_path.startswith("../") or worksheet_path not in archive.namelist():
                raise ValueError("The workbook references a missing worksheet.")
            worksheets.append(worksheet_rows(archive, worksheet_path, shared_strings(archive)))

        if not worksheets:
            raise ValueError("No readable worksheets were found in this workbook.")
        return extract_tracker_data(worksheets[0])


def shared_strings(archive: zipfile.ZipFile) -> list[str]:
    if "xl/sharedStrings.xml" not in archive.namelist():
        return []
    root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
    return [
        "".join(item.itertext()).strip()
        for item in root.findall(f"{{{MAIN_NS}}}si")
    ]


def parse_count(value: str) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def extract_tracker_data(rows: list[dict[int, str]]) -> dict[str, object]:
    baseline = {"applied": 0, "rejected": 0, "process": 0, "awaiting": 0}
    summary_labels = {
        "totalapplied": "applied",
        "rejected": "rejected",
        "processstarted": "process",
        "awaitingresponse": "awaiting",
    }
    for row in rows:
        metric = summary_labels.get(normalized(row.get(0, "")))
        if metric:
            baseline[metric] = parse_count(row.get(1, ""))

    companies: list[dict[str, object]] = []
    company_header_index = find_row(rows, 0, "Company")
    if company_header_index is not None:
        for row in rows[company_header_index + 1 :]:
            name = row.get(0, "").strip()
            if normalized(name) in {"referrals", "pendingcompanies"}:
                break
            if not name:
                if companies:
                    break
                continue
            details = []
            for column, label in ((1, "POC"), (2, "Location"), (3, "Salary"), (4, "Recruiter call"), (5, "HR notes")):
                value = row.get(column, "").strip()
                if value:
                    details.append(f"{label}: {value}")
            companies.append(new_record(name=name, website="", details=" · ".join(details)))

    referrals: list[dict[str, object]] = []
    referral_header_index = next(
        (index for index, row in enumerate(rows) if normalized(row.get(1, "")) == "personnel"),
        None,
    )
    if referral_header_index is not None:
        for row in rows[referral_header_index + 1 :]:
            company = row.get(0, "").strip()
            person = row.get(1, "").strip()
            if not company and not person:
                if referrals:
                    break
                continue
            if normalized(company) in {"pendingcompanies", "pending"}:
                break
            posting = row.get(2, "").strip()
            contact = posting if posting.startswith(("http://", "https://", "mailto:")) else ""
            details = [value for value in (row.get(3, "").strip(), row.get(4, "").strip(), row.get(5, "").strip()) if value]
            if person:
                referrals.append(new_record(
                    name=person,
                    company=company,
                    contact=contact,
                    note=" · ".join(details),
                    posting=posting,
                ))

    pending: list[dict[str, object]] = []
    pending_header_index = find_row(rows, 0, "Pending Companies")
    if pending_header_index is not None:
        for row in rows[pending_header_index:]:
            company = row.get(1, "").strip()
            if company and normalized(company) != "pendingcompanies":
                pending.append(new_record(company=company, role="", date=""))

    has_tracker_sections = any(
        header is not None
        for header in (company_header_index, referral_header_index, pending_header_index)
    )
    if not has_tracker_sections and not any(baseline.values()):
        raise ValueError("Could not find application totals, companies, referrals, or pending companies in this workbook.")

    return {
        "baseline": baseline,
        "companies": companies,
        "referrals": referrals,
        "pending": pending,
        "imported": len(companies) + len(referrals) + len(pending),
    }


class TrackerHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: object, **kwargs: object) -> None:
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def end_headers(self) -> None:
        if not urlparse(self.path).path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self) -> None:
        request = urlparse(self.path)
        if request.path in {"/", "/index.html"} and request.query != f"v={APP_VERSION}":
            self.send_response(302)
            self.send_header("Location", f"/index.html?v={APP_VERSION}")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        if request.path != "/api/state":
            super().do_GET()
            return
        try:
            state, exists = read_state()
        except (OSError, json.JSONDecodeError, ValueError) as error:
            self._send_json(500, {"error": f"Could not read {STATE_FILE.name}: {error}"})
            return
        self._send_json(200, {"state": state, "exists": exists})

    def do_PUT(self) -> None:
        if urlparse(self.path).path != "/api/state":
            self.send_error(404, "Not found")
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid JSON upload size."})
            return
        if content_length <= 0 or content_length > MAX_STATE_BYTES:
            self._send_json(413, {"error": "Saved application data is empty or too large."})
            return
        try:
            state = validate_state(json.loads(self.rfile.read(content_length).decode("utf-8")))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self._send_json(400, {"error": f"Invalid saved application data: {error}"})
            return
        try:
            write_state(state)
        except OSError as error:
            self._send_json(500, {"error": f"Could not write {STATE_FILE.name}: {error}"})
            return
        self._send_json(200, {"saved": True})

    def do_POST(self) -> None:
        if urlparse(self.path).path != "/api/import-xlsx":
            self.send_error(404, "Not found")
            return
        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(400, {"error": "Invalid upload size."})
            return
        if content_length <= 0 or content_length > MAX_UPLOAD_BYTES:
            self._send_json(413, {"error": "Choose an Excel file under 15 MB."})
            return

        body = self.rfile.read(content_length)
        content_type = self.headers.get("Content-Type", "")
        mime_message = BytesParser(policy=policy.default).parsebytes(
            f"Content-Type: {content_type}\r\nMIME-Version: 1.0\r\n\r\n".encode() + body
        )
        workbook_bytes = None
        if mime_message.is_multipart():
            for part in mime_message.iter_parts():
                if part.get_content_disposition() == "form-data" and part.get_param("name", header="content-disposition") == "file":
                    workbook_bytes = part.get_payload(decode=True)
                    break
        if not workbook_bytes:
            self._send_json(400, {"error": "Choose an .xlsx file to import."})
            return
        try:
            result = workbook_data(workbook_bytes)
        except (KeyError, ValueError, ET.ParseError, zipfile.BadZipFile) as error:
            self._send_json(400, {"error": str(error)})
            return
        self._send_json(200, result)

    def _send_json(self, status: int, payload: dict[str, object]) -> None:
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(encoded)


if __name__ == "__main__":
    server = ThreadingHTTPServer((HOST, PORT), TrackerHandler)
    print(f"Application tracker running at http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping application tracker.")
    finally:
        server.server_close()
