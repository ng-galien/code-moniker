import { useEffect, useRef, useState, type ReactNode } from "react";
import { stateTone, type UiState } from "../../shared/status";
import { Icon, type IconName } from "../icons";

export function StateBadge({ state }: { state: UiState }) {
	const tone = stateTone(state);
	const icon: IconName =
		tone === "ok" ? "check" : tone === "error" ? "error" : tone === "warn" ? "warn" : "refresh";
	return (
		<span className={`state-badge ${tone}`}>
			<Icon name={icon} size={16} />
			<span>{state}</span>
		</span>
	);
}

export interface SelectOption<T extends string> {
	value: T;
	label: string;
	meta?: string;
}

// Accessible custom listbox dropdown — zero raw <select> elements.
export function CustomSelect<T extends string>({
	value,
	options,
	onChange,
	ariaLabel,
	minWidth = 116,
}: {
	value: T;
	options: readonly SelectOption<T>[];
	onChange: (value: T) => void;
	ariaLabel: string;
	minWidth?: number;
}) {
	const [open, setOpen] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const current = options.find((opt) => opt.value === value) ?? options[0];

	useEffect(() => {
		if (!open) return;
		const onClick = (event: MouseEvent) => {
			if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setOpen(false);
		};
		document.addEventListener("mousedown", onClick);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onClick);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	return (
		<div className="cselect" ref={wrapRef}>
			<button
				type="button"
				className="cselect-trigger"
				style={{ minWidth }}
				aria-label={ariaLabel}
				aria-haspopup="listbox"
				aria-expanded={open}
				onClick={() => setOpen((v) => !v)}
			>
				<span>{current?.label ?? value}</span>
				<Icon name="chevron-down" size={16} />
			</button>
			{open && (
				<div className="cselect-menu" role="listbox" aria-label={ariaLabel}>
					{options.map((option) => (
						<button
							key={option.value}
							type="button"
							role="option"
							aria-selected={option.value === value}
							className={option.value === value ? "cselect-option selected" : "cselect-option"}
							onClick={() => {
								onChange(option.value);
								setOpen(false);
							}}
						>
							<span>{option.label}</span>
							{option.meta && <span className="muted mono">{option.meta}</span>}
						</button>
					))}
				</div>
			)}
		</div>
	);
}

export function SearchInput({
	value,
	onChange,
	placeholder,
	ariaLabel,
	width = 190,
}: {
	value: string;
	onChange: (value: string) => void;
	placeholder: string;
	ariaLabel: string;
	width?: number;
}) {
	return (
		<div className="search-box">
			<Icon name="search" size={16} />
			<input
				type="search"
				value={value}
				placeholder={placeholder}
				aria-label={ariaLabel}
				style={{ width }}
				onChange={(event) => onChange(event.target.value)}
			/>
		</div>
	);
}

export function ModalDialog({
	open,
	title,
	onClose,
	children,
	footer,
}: {
	open: boolean;
	title: string;
	onClose: () => void;
	children: ReactNode;
	footer?: ReactNode;
}) {
	const dialogRef = useRef<HTMLDialogElement | null>(null);

	useEffect(() => {
		const el = dialogRef.current;
		if (!el) return;
		if (open && !el.open) el.showModal();
		else if (!open && el.open) el.close();
	}, [open]);

	if (!open) return null;
	return (
		<dialog
			ref={dialogRef}
			className="cm-dialog"
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
			onClick={(event) => {
				if (event.target === dialogRef.current) onClose();
			}}
		>
			<div className="dialog-header">
				<span>{title}</span>
				<button type="button" className="btn btn-ghost btn-icon" aria-label="Fermer" onClick={onClose}>
					<Icon name="close" size={16} />
				</button>
			</div>
			<div className="dialog-body">{children}</div>
			{footer && <div className="dialog-footer">{footer}</div>}
		</dialog>
	);
}
